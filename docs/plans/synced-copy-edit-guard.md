# Plan: refuse hand edits of synced and generated copies

- **Date**: 2026-12-16
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (one Claude Code hook, one library module, tests, docs)
- **Target domain(s)**: claude-code hooks, sync tooling

## 0. Living record

- **Progress**: [x] plan audit [x] hook + library + tests [x] code audit [x] PR
- **Surprises & Discoveries**: see Decision Log.
- **Decision Log**:
  - TEMP route needs no allowance. `docs/runbooks/consumer-adoption/upstream-bugs.md` §Blocked on an upstream bug
    permits only runtime, env or DB unblocks and forbids patching upstream-owned source, and `sync-repin.mjs`
    writes through a script, not the Edit tool.
  - In the source repo the ownership oracle cannot answer (no `scripts/.sync-owned.json`, `.claude/skills/` is
    tracked), so "generated" is decided by the source directory `skills/<name>/` existing.
- **Outcomes & Retrospective**: shipped as designed. The code audit (2 rounds, final review approve) tightened the
  degraded paths: no legacy fallback when the host module fails (it warns), only a confirmed absence counts as
  absent, and dangling links are followed. Whether it changes agent behaviour in the paid test is not measured.
- **Idempotence and Recovery**: every step is a file edit; rerunning tests and `skills:check` is safe.

## 1. Context

A paid test showed an agent editing a synced copy directly in 11 of 11 scored runs, although `AGENTS.md`
forbids it. Such an edit is lost at the next sync.

### What catches it today

| Edit | Caught when | By what |
|---|---|---|
| `.claude/skills/**` here | push / CI | `skills:check` → `regenerate-skill-copies.mjs --check` |
| `.claude/skills/**` in a consumer | next sync | `sync-divergence.mjs` refuses a diverged tracked file |
| `scripts/.claude-skills/**` in a consumer | next sync | a warning, then overwritten (gitignored: git never shows it) |

No hook matches Edit, Write or NotebookEdit before the call (`.claude/settings.json` has `PreToolUse` for
`Bash|PowerShell` only).

### Code Trace (read at 68f920b51)

- `.claude/settings.json` registers hooks; it and `.claude/hooks/**` are synced to consumers.
- `scripts/lib/hook-host.mjs` `normaliseToolEvent` / `formatHookOutput` own host payloads and deny envelopes.
- `scripts/lib/upstream-ownership.mjs:114` `createUpstreamOwnershipOracle(repoRoot, candidates)`: git-ignore
  state under `scripts/.claude-skills/` ∪ the sidecar.
- `scripts/lib/sync-overrides.mjs` `loadOverrides` / `matchOverride` own whole-file holds and block declarations.
- `scripts/lib/is-source-repo.mjs` `isSourceRepoRoot(root)`.
- `scripts/lib/sync-entry-lists.mjs:210` and `scripts/lib/sync-inventory.mjs` list what ships;
  `tests/sync-settings-hook-closure.test.mjs` and `tests/hook-lib-closure-synced.test.mjs` gate it.

## 2. Proposed design

```mermaid
graph LR
  T[Edit / Write / NotebookEdit] --> H[.claude/hooks/synced-copy-guard.mjs]
  H -->|path not under a protected folder| A[allow, no output]
  H -->|protected folder| L[scripts/lib/synced-copy-guard.mjs]
  L --> O[ownership oracle + overrides + source-repo check]
  O -->|deny| D[deny with source file and command]
  O -->|allow| A
```

The hook is a dependency-free entry point: it imports only Node built-ins until a path is found to be
protected, and it can print the warning envelope itself. The library is one function
`decideSyncedCopyEdit({ repoRoot, relPath })` returning `{ decision: 'allow'|'deny', reason?, warning? }`.

Path resolution, before any allow:

1. A relative path resolves against the event's `cwd`, else the process cwd.
2. Two candidates are judged: the lexical path, and the path with its nearest existing ancestor realpath-resolved
   and the missing suffix kept (a new `Write` target does not exist yet). Either one denying, denies.
3. Each candidate gets its own repository root: the nearest ancestor holding `.git` (file or directory), so a link
   or an edit into another checkout is judged by the checkout it lands in.
4. Only a confirmed "no `.git` anywhere above" allows silently. Any other filesystem error allows with the warning.

Rules:

1. **Protected folders**: `scripts/.claude-skills/` and `.claude/skills/`, compared case-insensitively.
2. **Source repo and `scripts/.claude-skills/`**: nothing is synced into the source repo, so anything there is a
   stray or a fixture → allow.
3. **Source repo**: `.claude/skills/<name>/…` is denied when `skills/<name>/` exists. The message names
   `skills/<name>/…` and `npm run skills:regenerate`; for a shared reference it names
   `docs/audit/shared-references/<file>`. A skill with no source directory is allowed (hand-owned, or an orphan copy, see Limits).
4. **Consumer repo**: deny only what `createUpstreamOwnershipOracle` calls upstream-owned. A consumer's own skill
   is not in the sidecar → allow. The message says to fix it in claude-engineering-skills and names
   `cross-skill.mjs upstream report --affected-path <path>`. The path is put inside that command only when it
   matches `[A-Za-z0-9._/-]+` (safe in every shell); otherwise the command is shown with a placeholder word and the
   path on its own line, JSON-quoted.
5. **Holds**: a whole-file override in `.sync-overrides.json` allows the file (never under the tooling root;
   `matchOverride` already refuses). A block declaration does not allow the SKILL.md, because the sync splices and
   rewrites it; the message names the consumer's fragment file, which is editable.
6. **Failure is loud and open**: a library or transitive import that will not load, unparseable stdin, a failed
   root lookup, an unreadable overrides file, a degraded oracle or a thrown error allows the edit and prints a `systemMessage` plus a stderr line saying the edit was not checked.
   Ordinary paths never load a library. Unparseable stdin also warns, since the path is unknown.
   The oracle has three states, and "degraded" alone is not enough: an allow also warns when the oracle is `partial`
   and the source that was blind is the one that covers this folder (no readable sidecar for `.claude/skills/`; git
   could not classify for `scripts/.claude-skills/` and the sidecar does not list the file). This applies only in a
   consumer checkout (it has `scripts/.sync-owned.json`, `scripts/.sync-manifest.json` or `scripts/.claude-skills/`);
   any other repository has no sidecar by design and stays silent.
7. **Disable**: `SYNCED_COPY_GUARD_DISABLE=1`, matching the sibling hooks, documented and not advertised in the
   deny message.

Right-sizing: the band-aid is another sentence in `AGENTS.md` (already tried, failed). Over-built would be a
declared protected-path config or a `$PATH`/shell interceptor (rejected in `enforcement-mechanisms.md`). Chosen: one
hook over the existing oracle.

### Limits, stated

- Shell writes (`sed -i`, redirection, `Set-Content`, `git checkout`) are not covered.
- Hosts without Claude-style hooks get nothing. Copilot's Edit payload is not normalised by `hook-host.mjs`, so on
  Copilot only Write is refused.
- In the source repo, a copy left behind after its source skill was deleted or renamed is not refused: there is
  nothing to redirect the edit to, and `regenerate-skill-copies.mjs` removes it.
- `.claude/hooks/**` and other synced files outside the two folders are not covered.
- A consumer worktree without the hydrated tooling tree cannot run the check, and says so.

### Security considerations

The hook never reads the target file. It reads `.sync-owned.json`, `.sync-overrides.json` and directory entries,
and prints repo-relative paths only.

## 7. File-level plan

- `scripts/lib/synced-copy-guard.mjs` (create): `decideSyncedCopyEdit`.
- `.claude/hooks/synced-copy-guard.mjs` (create): PreToolUse entry.
- `scripts/lib/hook-host.mjs` (modify): normalise Claude `NotebookEdit` (`notebook_path`).
- `.claude/settings.json` (modify): register with matcher `Edit|Write|NotebookEdit`.
- `scripts/lib/sync-entry-lists.mjs`, `scripts/lib/sync-inventory.mjs` (modify): ship the hook and library.
- `tests/synced-copy-guard.test.mjs` (create); `tests/hook-lib-closure-synced.test.mjs` (modify).
- `docs/reference/enforcement-mechanisms.md` (modify): the guard, its limits, holds and the disable variable.

## 9. Testing and proof

**Proof plan**: spawn the real hook with a real Claude payload against temporary git repositories.

- Source layout: edit `.claude/skills/x/SKILL.md` with `skills/x/` present → denied, message names the source and
  the command. Edit `skills/x/SKILL.md` and a hand-owned `.claude/skills/y/` → no output.
- Consumer layout (managed `.gitignore`, sidecar): edit a `scripts/.claude-skills/` file and a synced skill →
  denied. Consumer's own file and own skill → no output. Held skill → no output. Blocked SKILL.md → denied naming
  the fragment.
- Paths: a symlinked directory pointing into a protected folder, a new file, an edit into a second checkout.
- Wiring: a test reads `.claude/settings.json`, takes the registered matcher and command, checks the hook and every
  library it loads are in `getSyncClosure()`, and runs that command in a consumer layout built from the closure, for
  Edit, Write and NotebookEdit.
- Degraded: library absent → edit allowed with a warning. A consumer with a missing or corrupt sidecar editing
  `.claude/skills/` → allowed with a warning; an unrelated repository → silent.
- Negative control: the deny cases are run first without the hook in place and fail.
