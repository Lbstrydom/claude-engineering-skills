# Plan: make the bundle work for people who only have VS Code
- **Date**: 2026-12-30
- **Status**: In progress — PR 1 (hooks) built; PR 2 (handover) and PR 3 (coordinator pulse) to follow
- **Author**: Claude + Louis
- **Scope**: backend (hook registrations, doctor, fleet CLI strings, skill prose; no UI)
- **Target domain(s)**: `claude-hooks`, `shared-lib`, `fleet`, `skills-content`

## 1. Context

Some users have VS Code and no desktop app. Three things fail them: the repo's hooks can block every edit, handover can run
out of time without saying which repo it skipped, and a coordinator in VS Code gets no automatic note when a worker finishes.
Each is one small PR. Host facts and their dates live in `skills/fleet/references/hosts.md` and `vscode-hooks.md`; this plan
holds decisions only. It follows [vscode-compatibility.md](vscode-compatibility.md).

## 2. PR 1: hooks start in every host, and never block because they could not start

**Problem.** Hooks were registered as `node .claude/hooks/x.mjs`, a string each host runs through a shell. When the shell cannot
find `node`, Copilot denies every edit and shell call, and Claude Code on Windows without Git Bash blocks too. The path was
also relative, so after a `cd` the hook silently did not run.

**Decisions.**

| Hook | Event | When it cannot start | Why |
|---|---|---|---|
| `synced-copy-guard` | PreToolUse | the edit proceeds | The next sync overwrites such an edit and the repo checks catch it. Blocking every edit costs far more. |
| `bash-grep-nudge` | PreToolUse | the command proceeds | It is advice. |
| `quickfix-scan`, `syntax-check` | PostToolUse | nothing | The tool already ran. |
| `legacy-surface-advisory` | UserPromptSubmit | the prompt proceeds | It is advice. |
| `arch-memory-check.sh` | UserPromptSubmit | the prompt proceeds; not run under Copilot | Copilot drops its output, so running it is wasted. |
| `install-cloud-deps.sh` | SessionStart | the session starts; not run under Copilot | It acts only in Claude Code cloud sessions. |

- Each `.mjs` hook has `command: "node"` with `args` on `${CLAUDE_PROJECT_DIR}` for Claude Code, plus `bash` and `powershell`
  strings ending in `exit 0` for Copilot, plus `onFailure: "continue"`.
- Rejected: `command` with `args` alone (Copilot then runs bare `node`, which fails and denies every call); a launcher script
  (one more file that can fail to start); porting the `.sh` hooks to Node (no current need).
- `doctor` gains `machine/host-env`: it warns about missing variables or Git Bash and prints the user-settings block. It never
  writes, and as a machine probe it never gates.

**Acceptance.**

1. Under the cut-down environment and from a subfolder, the guard still denies a protected edit in Claude Code's launch form.
2. With `node` missing, no registered hook exits non-zero in the form Copilot runs.
3. A consumer with the old registrations receives the new ones whole, and keeps events only it registers.
4. Tests 1 and 2 fail on the old registrations.

**Files.** `.claude/settings.json`, `scripts/lib/doctor/host-env.mjs`, `scripts/lib/doctor/probes.mjs`,
`skills/fleet/references/vscode-hooks.md`, `skills/fleet/references/hosts.md`, `skills/fleet/SKILL.md`,
`.claude/rules/vscode-host.md`, `.github/instructions/vscode-host.instructions.md`,
`docs/reference/enforcement-mechanisms.md`, `docs/runbooks/vscode-host-smoke.md`, `tests/hook-launch-form.test.mjs`,
`tests/doctor-host-env.test.mjs`, `tests/sync-settings-hook-closure.test.mjs`, `tests/synced-copy-guard.test.mjs`.

**Known limit.** Claude Code before 2.1.139 does not know `args`; there the hooks fail to start and the action proceeds.

## 3. PR 2: handover names what it skipped

Decisions are added with that PR.

## 4. PR 3: coordinator pulse in VS Code

Planned and audited separately: [vscode-coordinator-pulse.md](vscode-coordinator-pulse.md) holds its decisions.

## 5. Deferred until after the tooling freeze (2027-01-25)

- `handover prepare --to vscode`
- `touch --all`
- Cleaning up claims that a rollup already landed
