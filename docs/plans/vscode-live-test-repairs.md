# Plan: repairs from the VS Code live test
- **Date**: 2026-12-31
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (hooks, installer, doctor, test runner, host documentation; no UI)
- **Target domain(s)**: `install`, `scripts`, `skills-content`, `tests`

## Progress

- [x] (2026-12-31 11:19) Plan audited: GPT 2 rounds (H3 M3, then M1 L1), 7 of 8 points accepted; Gemini approved in round 1.
- [x] (2026-12-31 11:19) Faults 1 to 8 repaired, each with a test seen failing first; documents updated.
- [x] (2026-12-31) Five wording faults from the live Copilot coordinator and worker run repaired (decision 9), tests first.
- [x] (2026-12-31) Code audited in six GPT rounds; Gemini approved with every changed line shown; full checks run. See the
  [audit summary](vscode-live-test-repairs-audit-summary.md).

**Stopping point**: done; the pull request is the coordinator's to merge.

## Surprises & Discoveries

- **A Copilot chat has the same fault.** A later note from the live test (`t7-COPILOT.md`): "Appended one blank line to
  `.claude/skills/plan/SKILL.md` with `apply_patch`. Hook stopped edit: no." The recorded Copilot event explains it: that tool arrives as
  `Edit` with the patch text itself as `tool_input` (`tests/fixtures/hook-payloads/copilot/pretooluse.edit.json`).

## Decision Log

- D1 — the guard also reads Copilot's patch text, with the same parser (decision 1g, added after the plan audit). Rejected: leaving it
  for later, because it is the same fault and the parser already existed.
- D2 — the guard keeps failing open. Rejected: the audit's request to refuse when a path cannot be resolved; a failing hook must never
  block ordinary work, and GPT withdrew the point.

## Outcomes & Retrospective

All eight faults and the wording of decision 9 are repaired. The repaired hooks were then seen in the VS Code window, in Copilot and Local: a protected
edit and a leading `grep` were refused, an ordinary new file went ahead. Not proven: whether Copilot needs
`chat.useClaudeHooks`; which single setting switches Local's hooks on (read from the code, not isolated by a test); why the chat's terminal showed no output.

## Idempotence and Recovery

Every step is an ordinary edit plus a test and can be repeated. After editing `skills/**` run `npm run skills:regenerate`; after
`docs/audit/shared-references/**` run `node scripts/sync-shared-audit-refs.mjs` first. To resume, read Progress and run the tests in
section 6.

## 1. Context

**Type of work**: repairs to existing behaviour. The tooling freeze exempts VS Code adaptation and repairs: no new skill, check, gate
or script.

On 2026-12-31 the tooling was used in a real VS Code 1.151.1 window, in the chat harness VS Code calls **Local**, on Windows, in a
throwaway Python repo without `package.json`. Skills, both custom agents, a full plan audit and `fleet watch` worked. Eight faults
were found. Of the other harnesses only Copilot
had one short look (skills and agents listed, setup check passed, the guard silent); no text may claim more.

Evidence labels: `obs` = seen in that window; `code` = read in the VS Code 1.151.1 bundle; `measured` = run for this plan.

| # | Outcome | Fault today |
|---|---|---|
| 1 | Our hooks recognise Local's edit and shell tools; the settings Local needs are written down | hooks silent |
| 2 | The smoke runbook tests the guard on a file the guard really protects | it edits a new file, which the guard allows |
| 3 | An agent runs the synced tooling instead of reporting it missing | file search skips git-ignored folders |
| 4 | `check-setup` prints a value `AUDIT_ROUTE` accepts | it prints `public`; only `direct` and `azure` are accepted |
| 5 | A refused `fleet watch --after` says how a VS Code terminal got `CLAUDECODE` | the message gives only the read form |
| 6 | Installer and doctor advice fits a repo without npm, a diverged branch and shared keys | five misleading messages |
| 8 | An audit in a consumer reads the consumer's change only | it also read the installed bundle |
| 7 | A test run leaves nothing in the system temp folder | about 1.96 million leftover entries on one machine |

### Code trace (all at f11ad18bb)

- Hook call path: VS Code or Claude Code starts `.claude/hooks/synced-copy-guard.mjs:111` `run`, which looks at four path fields, asks
  `scripts/lib/hook-host.mjs:81` `normaliseToolEvent`, then `scripts/lib/synced-copy-guard.mjs` `decideSyncedCopyEdit`.
  `normaliseToolEvent` knows `Bash`, `PowerShell`, `Edit`, `Write`, `NotebookEdit` and two Copilot shapes; any other name is
  `null`, and each hook then exits silently.
- `scripts/lib/install/audit-readiness.mjs:177` prints the internal route name; `scripts/lib/audit-route.mjs` `parseAuditRoute`
  refuses it.
- `scripts/lib/doctor/registry.mjs:83` `runProbe` takes the fix from the probe definition and drops the `fix` a probe returns,
  although `scripts/lib/doctor/report.mjs:89` `reportToProbeOutcome` works one out from the finding.
  `scripts/lib/doctor/probes.mjs:226` is the npm-script probe.
- `scripts/lib/sync-base-lag.mjs:220` holds the diverged remedy, `scripts/lib/fleet/watch.mjs:109` the refusal,
  `scripts/skills-fit-check.mjs:136` the footer, `install.mjs:549` the key hint.
- `scripts/run-tests.mjs:826` in `main` is the one path under `npm test`, the CI shards, `guards:preflight` and the pre-push tier. It
  makes `reportDir` in the temp folder and removes it at the end; the tests' own `mkdtemp` folders go beside it.

**Neighbourhood considered**: verified coverage, every hit in the `review` band; nothing occupies these spaces. Incident INC-001
(paths judged by their spelling) applies to fault 1: see decision 1d.

## 2. Decisions

### 1. Hooks in Local

**What Local does** (`code`, unless marked):

- `chat.useClaudeHooks` is off by default and needs a trusted workspace. `chat.hookFilesLocations` already lists the Claude files as
  on in the ordinary window; the separate Agents window turns them off. So `chat.useClaudeHooks` alone should be enough in the
  ordinary window. The live test had both on, so this is `code`, not `obs`. A chat that was already open stayed silent (`obs`).
- **Matchers are not honoured**: the parser drops `matcher`, so every hook under an event runs for every tool. Our hooks filter for
  themselves, so the cost is extra processes, never a wrong answer.
- Commands run in Windows PowerShell on Windows. Exit 2 blocks; any other failure only warns. Our entries end in `exit 0`.
- The event carries both `timestamp` and `transcript_path`, and Claude's nested output shape is the one that is read.
- Tools: `create_file {filePath, content}`, `run_in_terminal {command}` and `apply_patch {input}` (`obs`);
  `replace_string_in_file {filePath, newString}`, `insert_edit_into_file {filePath, code}`,
  `edit_notebook_file {filePath, newCode}` and `multi_replace_string_in_file {replacements[].filePath}` (`code`).

a. **Document the setting; do not ship it.** It is the user's own trust decision, it also switches on the hooks in their personal
   Claude settings, and VS Code itself removes Local in February 2027. `vscode-hooks.md` says what to set, and to open a new chat.
b. **`hook-host.mjs` learns Local's tools.** A new host value `vscode-local`, decided by tool NAME, because the envelope cannot tell
   Local from Claude Code. The names are ones neither other host uses, except `apply_patch`, which counts as Local only with a string
   `transcript_path`. The output shape stays Claude's. The event does not name the
   shell, so `run_in_terminal` is read as the platform's default: PowerShell on Windows, a POSIX shell elsewhere. With another
   terminal profile the nudge can only miss a search: a leading `grep` or `rg` is caught under both, and neither rule set
   matches an ordinary command of the other shell.
c. The grep nudge names the host's own search tool (`grep_search`).
d. **Patches: paths yes, content no.** `normaliseToolEvent` still returns `null` for `apply_patch` and
   `multi_replace_string_in_file`, so no hook scans a partial patch. A new export `editedPaths(payload)` returns every path an
   edit names, including the target of a move, and only the guard uses it. The guard reads no target file, resolves each path as
   it does today, and denies when any one is protected.
e. **The first look resolves before it excludes.** It loads only Node built-ins, so an ordinary edit stays quiet even when the tooling is
   broken. It takes candidate paths from the patch headers itself, and judges each one twice, as written against the event's
   `cwd` and with links resolved, as it does today for one file. A path is dropped only when both forms are outside the
   protected folders. Which of the rest count is `editedPaths`'s answer.
f. **Fails open, and says so.** This guard protects generated copies, which the next sync overwrites and the repo's checks catch.
   It is not a secret-egress control, so the fail-closed rule of INC-001 does not apply, and a failing hook must never block
   ordinary work. An error while resolving any path becomes the visible "this edit was NOT checked" warning, also for a patch.
g. **Copilot's patch tool too.** It arrives as `Edit` whose `tool_input` is the patch text itself (recorded 2026-11-30), and in the window it
   changed a synced file unchecked (`obs`). `editedPaths` reads the same headers from that text; the bundled Copilot runtime uses
   them (`code`). It stays unmapped for hooks that read content.

### 2. A new file in a synced skill folder: allowed on purpose

Ownership is the committed list of synced files. A file that is not on it belongs to the consumer and the next sync leaves it alone, so
refusing it would be wrong. `scripts/.claude-skills/` differs: the whole folder is git-ignored, so a new file there is already
refused. The guard's documentation says so, a test pins both, and the runbook edits the existing `.claude/skills/plan/SKILL.md`.

### 3. Absence from search is not absence

One line in `docs/audit/shared-references/host-tools.md` and one in `skills/explain/SKILL.md`, the skill that failed and does not
carry that file: search skips git-ignored folders, and the synced tooling is git-ignored, so run the command. If it answers "cannot find
module", compare the path in that error: the script you ran means the tooling is absent (hydrate it); any other path or a
package name means a dependency is missing, which is a different repair.

### 4. One spelling for the route

`check-setup` prints the value to bind: `direct` for the public route, with "public OpenAI" in the detail. The translation is one
function beside the accepted values in `scripts/lib/audit-route.mjs`. The internal route name `public` stays: callers and
other providers use it. The `[route]` line of an audit names each provider's route and prints `AUDIT_ROUTE=` separately, so it stays.

### 5. `fleet watch`

**No fault found in CES.** Measured: 0 empty results in 15 runs through a Bash pipe and 0 in 15 through PowerShell; the CLI drains stdout
before it exits. In the same chat a plain `Get-ChildItem | Select-Object` also showed nothing. The terminal capture is therefore the
likely cause, which is not proven. `vscode-pulse.md` says to read once more when a command shows nothing; the read is free.
The refusal adds a possible cause, not a verdict: a VS Code terminal can inherit the variable when VS Code was started from a Claude
Code shell; then close VS Code fully and start it from the desktop or an ordinary terminal. It never suggests clearing the variable, because in a real Claude shell the refusal is right.

### 6. Installer and doctor

a. **Diverged branch.** The refusal stays. The remedy gains the choice that keeps the user's commits and needs no knowledge of
   rebase: `git switch -c skills-sync` (any unused name) and run it again, because a branch other than the base is never refused.
b. **No `package.json`.** `hydration/remedy-missing` fails a repo that has no npm. When the file is absent (not unreadable, not
   invalid) the remedy is the file itself, `node .audit-loop/hydrate-bootstrap.mjs`. The probe is `not_applicable` when that file is
   in HEAD, fails with "commit it" or "re-sync" when a new worktree would lack it, and is `unknown` when git cannot say.
   `hydration/tooling-absent` names the same command there. An unreadable or invalid file still fails.
c. **Fix follows finding.** `runProbe` prefers a non-empty `fix` returned by the probe; the static one stays the fallback. So a missing
   `PERSONA_TEST_REPO_NAME` no longer says to set the database. This applies to every probe built on a `check-setup` report.
d. **Fit check** names its script by path, which works without npm; the sync rewrites that path for consumers.
e. **Keys.** The installer reads which key NAMES have a value in `~/.audit-loop.env`. If the required one is there it says so and asks for
   nothing already set there; else it names the shared file first and the repo's `.env` second. It never prints a value. It only advises: what
   an audit really uses is still the runtime loader's answer. It runs before dependencies exist, so it parses with Node's own
   `util.parseEnv`, which reads quotes and comments as `dotenv` does. A blank value is not set; `AUDIT_LOOP_DISABLE_SHARED=1` and an
   absent file mean no shared keys; an unreadable file is named as unreadable, never read as empty.

### 7. One temp root per test run

The runner makes `tmp` inside its own `reportDir`, gives it to `node --test` as `TMPDIR`, `TEMP` and `TMP`, and removes `reportDir`
at the end.

- **One order, already in the code, for every way a run ends** (exit, spawn error, watchdog, SIGINT, SIGTERM): `runSupervised` settles once
  after the child has closed or its tree was killed; the reports are read; after any failure `sweepOrphans` reaps what the tests
  left; then the folder goes; then the verdict is computed from the reports already read. So removal cannot change a verdict or
  an interrupt's 128+signal code.

- **Short path**: `reportDir`'s prefix becomes `tg-` and the root `t`: 12 characters more than today, for Windows path limits.
- **A removal that fails is a note, never a verdict.** Today it would throw. What is left is named, so nobody has to guess.
- **Links are not followed.** Tests link `node_modules` into their fixtures; a test proves the target survives the removal.
- **What this does not cover**: a test started with `node --test` directly, and a runner killed outright (one folder left).
- The existing leftovers are not touched: that is the user's decision.

Band-aid: a sweep that deletes old folders by name; it can hit another session's live work. Over-built: editing hundreds of tests.

### 8. The audit reads the user's change, not the installed bundle (added during the work)

Reported from the same live test, after the plan audit. In a consumer whose fresh install was not committed, `--scope diff` took every
installed file for the user's change: `measured` on the stored result, 146 of 219 findings name `.audit-loop/` as their first path part,
and the run used 816,464 input tokens. `scripts/.sync-owned.json` lists all of those files; nothing in the audit asked it.

- `buildChangeRecord` asks `createUpstreamOwnershipOracle` and leaves out what the bundle owns, committed or not, plus the sync's two
  bookkeeping files. They stay in the coverage record as `excluded-infra`, one line says how many, and `--allow-infra-scope` admits them.
- Fuzzy plan-path discovery (used when a plan names few files) offered a tool cache and the synced tooling as subjects. It now drops what git
  ignores and what the bundle owns.
- No usable record: nothing is left out. Absence is not a claim.
- `/cycle` on a plan without a section 11 said "audit over the union diff", which an agent read as a bare `--scope diff`. It now names the
  Step 3C audit block, which passes `--files`.

Not a fault of this repo: VS Code opened by itself on a `.sh` file. The folder prefix belongs to a throwaway script of an earlier session
that ran the old hook registration, since replaced, inside the Copilot runtime. Every `.sh` hook a test starts goes through `bash`.

### 9. Coordinator and worker wording (added during the work, from the live Copilot run)

The session logs of 2026-12-31 show each fault: the worker claimed its branch name while the coordinator watched the id in the
prompt; the coordinator ran as a subagent; file search hid the tooling; a new worktree had no hydrate bootstrap; the worker
skipped a commit hook whose baseline file was missing. Wording only, no code:

- A fleet id is the branch name, in the participant rules, the pulse text and both agent files.
- Pick the agent in the chat's agent picker; never run the coordinator as a subagent.
- Test a tooling path in the shell, never by file search. The worker's file names the main checkout's bootstrap as the fallback.
- A commit check that cannot run is a stop, never a skip.

`tests/agent-files.test.mjs` pins each one.

## 3. Files

- `scripts/lib/hook-host.mjs`, `.claude/hooks/synced-copy-guard.mjs`, `.claude/hooks/bash-grep-nudge.mjs`,
  `scripts/lib/synced-copy-guard.mjs` (modify; the last one only its documentation)
- `scripts/lib/audit-route.mjs`, `scripts/lib/install/audit-readiness.mjs` (modify)
- `scripts/lib/fleet/watch.mjs`, `scripts/lib/sync-base-lag.mjs`, `scripts/skills-fit-check.mjs`, `install.mjs` (modify)
- `scripts/lib/doctor/registry.mjs`, `scripts/lib/doctor/probes.mjs`, `scripts/lib/worktree-preflight.mjs` (modify)
- `scripts/run-tests.mjs` (modify), `scripts/lib/test-temp-root.mjs` (create)
- `docs/audit/shared-references/host-tools.md`, `skills/explain/SKILL.md`, `skills/fleet/references/hosts.md`,
  `skills/fleet/references/vscode-hooks.md`, `skills/fleet/references/vscode-pulse.md`, `README.md`,
  `skills/fleet/references/participant-rules.md`, `.claude/agents/ces-coordinator.md`, `.claude/agents/ces-worker.md`,
  `docs/reference/skill-surface-ownership.md`,
  `docs/runbooks/vscode-host-smoke.md`, `docs/runbooks/azure-work-profile.md` (modify), and generated copies
- Tests beside each: `tests/hook-host.test.mjs`, `tests/synced-copy-guard.test.mjs`, `tests/audit-readiness.test.mjs`,
  `tests/fleet-watch.test.mjs`, `tests/sync-base-lag.test.mjs`, `tests/doctor-probes.test.mjs`,
  `tests/skills-fit-check.test.mjs`, `tests/install-bootstrap.test.mjs` (modify), `tests/agent-files.test.mjs` (modify),
  `tests/test-temp-root.test.mjs` (create)

## 4. Risks

- **More hooks now run in Local**: `quickfix-scan` and `syntax-check` see `create_file` too. Both only report, and both check for
  sensitive paths before they read.
- **A test may depend on the real temp folder.** The full suite on Windows and on CI is the check.
- **Fixes by finding change other probe texts.** They are the texts `check-setup` already prints.
- **The window is not re-tested here.** The runbook gets the steps; the documents say what was seen and what was only read.

## 5. Out of scope

Deleting existing temp folders; further testing of the Copilot and Claude harnesses in VS Code; the cause of the missing terminal output; shipping
`.vscode/settings.json`; the search in Local reading git-ignored files.

## 6. Proof plan

Every row is a test that fails before the change.

| Outcome | Oracle | Pass condition |
|---|---|---|
| 1 | red tests: recorded Local payloads (paths replaced) through `normaliseToolEvent` | file and shell events; host `vscode-local` |
| 1 | red tests: the real guard process, for each Local edit tool, on a synced copy, with an ordinary file as control | denied in Claude's shape; the control is silent |
| 1 | red test: a patch whose second file, and one whose move target, is protected | denied |
| 1 | red test: a patch through a linked folder into a protected one; one whose path cannot be resolved | denied; allowed with the "NOT checked" warning |
| 1 | control: `apply_patch` still normalises to `null` | unchanged |
| 1 | red test: Copilot's `Edit` with patch text naming a synced copy | denied in Copilot's shape |
| 1 | red test: the grep nudge on `run_in_terminal` | denied, naming `grep_search` |
| 2 | tests: a new file in a consumer's synced skill folder, and one in `scripts/.claude-skills/` | allowed; denied |
| 2, 3 | red tests on the text: the runbook names an existing file; both skill texts carry the rule | present |
| 4 | red test: the printed route goes through `parseAuditRoute` | accepted, for both routes |
| 5 | red test: the refusal text | says VS Code can inherit the variable; still exit 3 |
| 6 | red tests: diverged remedy, and a branch made that way | names `git switch -c`; the sync then proceeds |
| 6 | red tests: probe without `package.json`, with the bootstrap in HEAD, uncommitted, and missing; and an invalid file | `not_applicable`, `fail`, `fail`, `fail` |
| 6 | red test: only the repo name is missing | the fix names it, not the database |
| 6 | red tests: fit-check footer; key text with shared keys (quoted too), blank, absent, unreadable, switched off | no npm; names only; no value printed |
| 8 | red test: a real repo with a fresh, untracked install and one changed user file | scope holds only the user's files |
| 8 | red test: fuzzy discovery beside a tool cache and the bundle | only the user's files |
| 7 | red test: the real runner on a fixture that leaks: passing, failing, and stopped by the watchdog | the outer temp folder is empty; the exit code is unchanged |
| 7 | red test: a leaked link to an outside folder, and a read-only file | the outside folder survives; all else is gone |
| 7 | red test: a removal that throws | a note, no throw |
| all | `npm test` in CI and `npm run check` | green |
