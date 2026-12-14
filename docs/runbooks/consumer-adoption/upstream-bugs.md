# Consumer adoption: Upstream bugs

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Blocked on an upstream bug

Patching upstream-owned **source** in a fork or consumer is never allowed (see
the governance rule in AGENTS.md). A **runtime / env / DB** unblock — say an
`ALTER` while a schema migration is pending upstream — is acceptable if you:

1. report the bug so it is fixed here (`cross-skill.mjs upstream report`);
2. **label it `TEMP — pending upstream fix`** wherever it lives; and
3. **reconcile** once the fix lands (`git pull upstream` +
   `setup-postgres --migrate`, etc.).

Prefer waiting when it is not urgent. The failure this prevents is a local DB
workaround that *diverges* from the eventual upstream migration, or that leaves
the live schema silently ahead of the migration ledger.

## Reporting an upstream bug — file it, don't paste it

Condensed out of AGENTS.md 2026-08-10; the governance rule ("a failure in
`scripts/.claude-skills/**` is an UPSTREAM bug — never patch the synced copy")
stays resident there.

**From the consumer:**

```bash
node scripts/.claude-skills/cross-skill.mjs upstream report --title "…" --affected-path <synced path>
```

The body goes on **stdin**. The command auto-captures the repo, the **bundle
sha**, and whether the cited path is really upstream-owned.

**From here (the source repo):** `npm run upstream:issues` to list, then
`upstream ack` / `upstream fix --commit <sha>` / `upstream wont-fix --id <id>`.
`/ship-checked` Step 0.5h prints the open count — **advisory**: cloud state nudges, never
blocks.

**Pass notes on stdin, not as an argv string.** Every `--note` accepts `-`, which
reads the note from stdin the way `upstream report` already reads its body:

```bash
printf '%s' 'the note, with a `backtick` and a $VAR, verbatim' | node scripts/cross-skill.mjs upstream fix --id THE_FULL_UUID --commit SHA --disposition test:tests/upstream-issue-annotation.test.mjs --note -
```

An argv note reaches the CLI already rewritten by the shell, and nothing
downstream can tell: closing `0f5d87a2` on 2026-08-30, an unescaped backtick ran
as command substitution and elided one sentence from the stored text.

**Correcting a note after the fact:** `upstream annotate --id THE_FULL_UUID --note -`.
The log is append-only by trigger and the four lifecycle values are CHECK'd, so
the only repairs previously available were both wrong — rewrite the append-only
row, or emit a second `fixed` event, corrupting the lifecycle record to fix a
typo. `annotate` appends a fifth, **state-neutral** `annotation` event: it is
rendered in the history and deliberately skipped by every state derivation, and
it is legal from a terminal state (that is the case it exists for). It requires
the **FULL uuid**, for a different reason than a closure does — a closure needs
it because the committed disposition ledger is keyed by what was typed; an
annotation needs it because the row it writes can never be moved or removed, and
a prefix that resolves to the wrong issue is undetectable.

**With the cloud off, an annotation is QUEUED, not discarded.** It write-aheads to
`.audit/upstream-annotation-outbox/` (its own directory — one payload shape per
validator) and every later `upstream` verb drains it, exactly as `upstream report`
has always worked. The envelope carries the event row's primary key, so a replay
after a lost acknowledgement conflicts on it instead of appending a second copy
of the note. A terminal refusal (the issue does not exist, or the id is
ambiguous) is moved to `rejected/` rather than retried — the drain is capped and
oldest-first, so one unfixable envelope at the head would starve every
correction behind it.

**Reading the log:** `upstream history --id THE_ID_OR_PREFIX --worksheet`. A prefix
is fine here (it is a read). The card marks annotations as state-neutral and
REPORTS — never reconciles — a disagreement between the folded event stream and
the row's `state` column, since the two are written in one transaction and can
only diverge via an out-of-band write.

**When your store is private by policy: `upstream report --export`.** A consumer
that declares `"upstreamReachable": false` ([diagnostics.md](diagnostics.md#a-store-that-must-never-be-queried-from-outside-upstreamreachable-false)) cannot have its reports read
by the maintainer, so the report travels by hand. Add `--export --slug SLUG` to
the same command (SLUG is `[a-z0-9-]{1,32}` and must not be one of your own
repo, owner or package names). The body must come on **stdin**: an argv `--body`
is refused with `--export`, because a backtick in it runs as command substitution.

```powershell
Get-Content body.txt | node scripts/.claude-skills/cross-skill.mjs upstream report --export --slug consumer-a --title "Sync drops a line" --severity HIGH --affected-path scripts/lib/file-io.mjs
```

1. The report is filed into **your own** store exactly as before (original text,
   gently redacted), and a second, sanitized rendering is written to
   `.audit/upstream-exports/<fingerprint>-<hash>.md` (gitignored), with your
   repo, owner and package names replaced by the slug. A `.json` record beside it
   holds the fingerprint, the file hash and whether filing succeeded, and no text.
2. The command prints `CES is a PUBLIC repository: whatever you paste there is
   public. Read the file before you paste it.` on stderr every time. Do that:
   read the whole file, then paste it into a new issue on the CES repository
   yourself. Nothing is ever sent for you.
3. The export is scanned first, and a hit (a hostname, DSN, IP address, email,
   home or drive path, secret shape) refuses the whole command with the category
   names: nothing is written or filed. The scan is a **screening aid for known
   shapes**, not proof the text is free of confidential meaning; the human read
   is the control. Rewrite the report and run it again; a re-run of unchanged
   text completes whatever step failed, and changed text makes a second file.

Matching a GitHub issue back to the local export record (`upstream match-issue`)
is planned, not built.

Why the worksheet exists (2026-07-31): prose reports arrived with a non-existent
path, against an unknowable version, for a bug fixed the day before. The
worksheet answers "already fixed?" mechanically. Two reports sat unread on
2026-08-01, one of them already fixed 45 minutes earlier. Bodies are readable by
every repo sharing the DSN. Plan:
[`upstream-issue-reports.md`](../../plans/upstream-issue-reports.md).

### Five shapes consumers keep reporting (2026-08-08, extended 2026-09-03)

Check for these when adding a gate or a nudge. Each is a general defect class,
not a one-off. AGENTS.md carries the five one-line rules; the incidents and the
measured inert windows are here.

**(1) A read handing back a key its writer rejects.** `/ship-checked` 0.5e listed
unclosable rows for weeks because `unremediated_acceptances` projected
`audit_finding_id` while its only closer needs `--fingerprint` — two reports, one
column. **A new close-this-row nudge means a new row in**
[`view-writer-key-contract.test.mjs`](../../../tests/view-writer-key-contract.test.mjs).

**(2) A gate judging files the repo does not own.** `context:check` scanned a
vendored, gitignored `.agents/skills/**/CLAUDE.md` and exited 1 on a clean repo.
The right predicate is **ignored AND untracked**, not a longer exclusion list
(which grows per vendoring tool). Ask it of the **candidates**, never of the
repo: a whole-repo `git ls-files --others --ignored` is megabytes of
`node_modules`, ENOBUFS past `spawnSync`'s 1MiB `maxBuffer`, and a fail-open
guard reads that as "nothing disowned" — inert 2026-08-08 → 08-10, green
throughout.

**(3) A check verifying one direction only.** `sync-isolation-verify` walked
manifest→disk, so 100 orphaned executables were invisible *by construction*. Gate
**2C** now walks disk→manifest over `scripts/.claude-skills/` alone — other
directories hold consumer-owned files, and flagging those earns a bypass. Ask of
any set comparison: **which side am I iterating, and what is unrepresentable from
it?**

**(4) A documented command whose tooling cannot be present where it runs.** A
linked git worktree receives only **tracked** content, so a remedy that rides on
a synced script or a `.claude/` hook is absent in exactly the tree that needs it.
It must ride on `package.json` instead. Gate: `npm run worktree:preflight:gate`.
Detail: [§Linked git worktrees](linked-worktrees.md#linked-git-worktrees--the-tooling-tree-is-not-there).

**(5) A synced SKILL.md naming an `npm run` alias, or a `docs/` file outside the
sync closure.** The sync deliberately never merges scripts into a consumer's
`package.json` and ships one `docs/` file, so both pointers are claims about
another repo that nothing can make true. **Name synced tooling by path** —
`node scripts/<name>.mjs`, which the rewriter turns into
`scripts/.claude-skills/<name>.mjs` — and the text works in both layouts.

Shipped four times before the gate existed, which is why it is a class and not a
typo:

1. `skills:hydrate` plus a runbook pointer, across all 16 skills.
2. `/ai-context-management` inert in every consumer: its instructions were gated
   behind `npm run context:check` while only its detector was synced.
3. `/ship-checked` and `/security-strategy` appended `--if-present` to a missing alias —
   which **exits 0 having run nothing**, so the skill reported success.
4. Two shared references promised `.audit/` is swept "in every consumer" by a
   script the sync does not ship.

Gate: `npm run skills:consumer-refs:gate`. It is a **ratchet**, not a bright
line, because only intent can say whether an unreachable pointer is a defect:
an undeclared kind, a declared kind growing a new site, and a declaration
matching nothing all fail. Each entry in `.skill-consumer-refs-baseline.json`
carries a disposition and a written reason.
