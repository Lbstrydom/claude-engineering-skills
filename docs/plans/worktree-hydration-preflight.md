# Plan: refuse an unhydrated worktree at pre-push, in milliseconds, with the exact remedy
- **Date**: 2026-12-06
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (one pure assessor, one hook wiring, one runbook paragraph; no UI) · stack `js-ts`
- **Target domain(s)**: `scripts`, `shared-lib`
- **Origin**: upstream report `26d0993a` (wine, 2026-12-05, twice). Louis asked 2026-12-06 to fix every reported issue fully.

## 1. Problem (measured by the reporter, wine vision PR2 and placement C)

A push from a fresh linked worktree started the pre-push gate and failed minutes in for ENVIRONMENT reasons: an empty
`node_modules`, and a missing generated `public/index.html`. Each cost a wasted gate run plus a re-push, and read as a
test failure. `git worktree add` copies tracked files only; the gitignored `scripts/.claude-skills/`, `node_modules/` and
build outputs are all absent. The worktree-preflight marker already names the remedies, but only to a reader who opens a
SKILL.md; the hook never asked.

## 2. Design (extends `worktree:preflight:gate` / `skills:hydrate`; adds no second hydrator)

`scripts/lib/worktree-hydration.mjs` — `assessHydration(root)` returns `{ok, problems[{kind, what, remedy}]}`:

| kind | detected as | remedy |
|---|---|---|
| `node_modules` | any dependency/devDependency of package.json (or of an npm workspace) does not RESOLVE as Node resolves it (`node_modules/<name>` here or in an ancestor) | `npm ci` |
| `tooling` | consumer (tracked `.audit-loop/hydrate-bootstrap.mjs` present) AND `scripts/.claude-skills/` missing or empty | `npm run skills:hydrate` |
| `input` | a path listed in the tracked `.worktree-required-inputs.json` is absent (each entry carries its own remedy, e.g. `npm run prebuild`) | per entry |
| `declaration` | package.json or the declaration file unreadable/malformed | fix the file |

`prepush-check.mjs` `main()` calls it BEFORE the lease and the sandbox. A problem prints `pre-push NOT RUN`, every
distinct remedy once, and exits 1. Exit 1, not 0: a push that verified nothing must not pass.

## 3. Not doing (and why)

- No auto-hydrate: a hook that mutates the tree on push is a surprise; `skills:hydrate` stays an explicit command.
- No generic "build outputs" guess: only what the consumer DECLARES. A guessed list is a false refusal in every repo
  that lacks the guessed file; the source repo (no bootstrap) needs no synced tooling and is not refused for it.
- No escape flag: `git push --no-verify` already exists for the rare deliberate case.

- Declarations are read from the CHECKOUT being pushed from, not the pushed commit. The question is whether THIS worktree is
  hydrated, which is working-tree state; the gate's own sandbox is built from the commit separately. A dirty declaration file can
  therefore refuse or pass a push the commit would not: accepted, `--no-verify` exists, and the refusal names what it saw.
- No default declaration for any consumer: `.worktree-required-inputs.json` is consumer-owned. Wine's `public/index.html` is
  detected only once wine commits the file (reported to the coordinator as the follow-up that closes the wine half of 26d0993a).
- `scripts/.claude-skills/` is judged by `non-empty`, matching the reported failure (absent); a partial sync is the hydrate
  bootstrap's stamp check, not this refusal.

- This is a FAST resolver check (seconds, no npm), not `npm ls`: a dependency resolves when a parseable
  `node_modules/<name>/package.json` exists here or in an ancestor; entry points and versions are not verified. Workspace
  patterns are `*`, `**`, `{a,b}` and `!` exclusions; any other syntax (`[ ]`, `?`) is refused as a declaration problem rather
  than skipped, and the walk is bounded by the pattern depth.

## 4. Tests (red first — `tests/worktree-hydration.test.mjs`)

Real temp trees, real assessor: hydrated passes; each missing piece refused with its remedy; empty (not just absent)
`node_modules` and `scripts/.claude-skills/`; source repo not refused; malformed declaration never a silent pass; all
problems reported together in remedy order; the hook spawned in an unhydrated git repo exits 1 with `NOT RUN` before any
sandbox line is printed.

## 5. Acceptance

- `node --test tests/worktree-hydration.test.mjs` green; red before the module existed.
- `npm run worktree:preflight:gate`, `skills:check`, `plans:index:check` green.
