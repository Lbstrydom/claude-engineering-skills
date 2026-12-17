# Guard: a sync flag swallowed by npm must not sync every consumer

- **Date**: 2026-12-17
- **Status**: Complete
- **Scope**: Backend

## Problem

`npm run sync` with a flag and no `--` hands the script no flag at all, so `--target` or `--dry-run`
silently becomes a real sync of every consumer. Only prose in AGENTS.md warned about it.

## Measured (npm 11.7.0, Node 22.24.0, scratch package)

| Typed after `npm run s` | Environment | Script argv |
|---|---|---|
| `--target=wine` | `npm_config_target=wine` | empty |
| `--target wine` | `npm_config_target=true` | `wine` |
| `--dry-run`, `--dry-run=true`, `--dry` | `npm_config_dry_run=true` | empty |
| `--dry-run=false`, `--no-dry-run` | nothing | empty |
| `--target=` | `npm_config_target` empty | empty |
| `--no-prompt`, `--no-merge`, `--no-pull` | `npm_config_prompt`, `_merge`, `_pull` empty | empty |
| `-- --target wine` | nothing | `--target wine` |

A parent npm process's `npm_config_*` reaches nested runs, and npmrc keys arrive the same way.

## Design

`scripts/lib/npm-swallowed-flags.mjs` checks each CLI's own flag list against `npm_config_*`, only when
`npm_lifecycle_event` is set. A flag the script also received is fine. A value identical to an npmrc
line is excused, except `dry-run`. It runs before any write in `sync-to-repos`, `sync-pr`,
`sync-refresh` and `sync-repin`. `sync-pr` also refuses `--flag=value`, which its readers silently drop.

The band-aid would be a check of `--target` and `--dry-run` in one script; a wrapper around `npm` was
rejected before (enforcement belongs in the code that acts).

## Accepted limits

- A mistyped or abbreviated name (`--targ=wine`) is not a sync flag and is not detected.
- `--dry-run=false` leaves no trace; it asks for a real run anyway.
- An npmrc value identical to a typed one is excused.
- A value exported as `npm_config_target` in the shell is refused under `npm run`; the message says how to proceed.
- pnpm and yarn were not measured.
- Read-only `sync:check`, `sync:status`, `sync:version-check` are not guarded.

## Acceptance Criteria

- Each swallowed form exits non-zero before any write and prints the command with `--`.
- Plain `npm run sync`, `npm run sync -- --target X` and direct `node` runs are unchanged.
- One test drives real `npm run`.
