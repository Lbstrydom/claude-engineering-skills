# Consumer adoption: Diagnostics, tokens and the store

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Diagnostics — the doctor

> **Sync-contract verdicts (cluster B, 2026-10-25).** `check-setup` (and so the doctor) now **FAILS**, with the exact install
> command for your package manager, when a required bundle package is not durably declared in `package.json` — the sync only
> ever warned. A diverged file that is byte-identical to an *earlier* upstream version is replaced quietly as a stale snapshot
> (looked up in the source repo's history; any git doubt keeps the refusal). `sync:pr` says `clean-bundle-differs` /
> `clean-unverified` rather than `clean` when the consumer's bundle stamp is not the source's current commit, and commits the
> sync-managed `.gitignore` block (only when it is the sole change to that file). `upstream fix --commit` run in a consumer
> fetches the upstream commit before storing it.

Hitting friction? Before reaching for any of the scattered checks below
(sync isolation, worktree preflight, setup, azure/runner doctors — each is
still documented in its own section, listed in [the index](../consumer-adoption.md)), run the **one** command
that covers every known adoption-friction class:

```bash
# RECOMMENDED — pinned to an immutable commit, once you know a good one
npx github:Lbstrydom/claude-engineering-skills#<sha> doctor [target-repo]

# once hydrated — inside the consumer repo
node scripts/.claude-skills/doctor.mjs

# quick, from anywhere, no hydration needed — resolves the default branch
# TIP at request time; prefer the pinned form above once you can
npx github:Lbstrydom/claude-engineering-skills doctor [target-repo]
```

`npx` is a stage-0 bootstrap prerequisite (Node.js + npm on YOUR machine), independent of
whatever package manager the target repo itself uses (round-3 audit M2/M12) — it runs
before any target-repo package manager can even be detected. The two `node scripts/…`
forms above use whichever manager already hydrated `scripts/.claude-skills/`.

Every finding carries a `Fix:` line. Advisory by default (exit 0 — findings
are payload, not failure); pass `--gate` for a CI-style exit code, `--json`
for machine-readable output, `--only <id,id,...>` to narrow what's printed
(never what `--gate` checks), `--consumer-root <path>` to diagnose a repo
other than the one the code runs in (`install.mjs doctor <target>` always
passes this explicitly).

**Two acquisition stages, two different trust properties — this is why the
pinned form is the recommended default, not just a "security-sensitive"
footnote.** `npx github:...` fetches this installer via npx's own spec
resolution (stage 0). An UNPINNED spec (no `#<sha>`) resolves the default
branch's TIP at request time — mutable, not integrity-verified —
and `install.mjs`'s `--ref` flag cannot protect this stage at all: it is
parsed only after the code stage 0 already fetched is running. `--ref` (or
the default branch) IS then resolved to an immutable SHA before
`install.mjs` acquires the bundle `doctor.mjs` runs from (stage 1) — that
part is reproducible regardless. The `#<sha>` form pins BOTH stages at once,
using nothing but an ordinary npx capability:
`npx github:Lbstrydom/claude-engineering-skills#<sha> doctor [target-repo]`.
Prefer it whenever you can supply a known-good commit; reach for the
unpinned form only for a quick, low-stakes first look.

**Closing an upstream report** (`cross-skill.mjs upstream fix|wont-fix`)
requires `--disposition probe:<doctor-probe-id>|test:<tracked-test-path>|exempt:<reason>`
— naming the doctor probe that now detects the failure class, the
regression test that closes it, or a written reason neither applies.
Ratcheted in `npm run check` by `upstream:coverage:gate`; see
[Reporting an upstream bug](upstream-bugs.md#reporting-an-upstream-bug--file-it-dont-paste-it).

### GitHub token permissions — stop rediscovering the 403

`check-setup` (and the doctor's `machine/github-permissions` probe) reports
which GitHub token you are actually using and which permissions it holds:

```bash
node scripts/.claude-skills/check-setup.mjs
```

Every consumer running `/ship-checked`, `/audit-code` or `cross-skill.mjs` eventually
hits a `gh` command that dies on a bare `403`, and each one rediscovers by
trial and error which permission was missing. GitHub already answers that
question on every REST response — it is just not printed anywhere a human
looks. Measured 2026-08-28 with `gh api -i`:

```
repos/{owner}/{repo}/commits/main/check-runs → 403
X-Accepted-Github-Permissions: checks=read
```

The header comes back on `200`s and `403`s alike, so the section probes a
table of **read-only** endpoints and reads the required permission back out
of the response. **Permission names are never hardcoded** — a hardcoded table
is a claim about GitHub's authorization rules that nothing keeps current, and
it would drift silently the next time GitHub re-partitions a permission.

Two credential models, two headers, both handled (a classic `gho_`/`ghp_`
token gets **no** `X-Accepted-Github-Permissions` at all — verified live):

| Token | Required-access header | Granted set |
|---|---|---|
| Fine-grained PAT / App | `X-Accepted-Github-Permissions: checks=read` | probe outcome per endpoint |
| Classic PAT / OAuth | `X-Accepted-Oauth-Scopes: repo` | `X-Oauth-Scopes` on any response |

Reading what it tells you:

- **GRANTED / MISSING / UNKNOWN.** `403` is MISSING. `404` is deliberately
  UNKNOWN, never MISSING: GitHub answers `404` both when a fine-grained token
  cannot see a resource at all and when the resource genuinely does not exist
  (a repo with no branch protection). Calling that MISSING would send you to
  fix a permission that was never the problem.
- **Write access is documented, never probed.** Every endpoint that would
  prove a write permission has a side effect — dispatching a workflow, opening
  a PR, filing an issue. A setup doctor must not change what it inspects, so
  the write requirements are printed as a table and left untested.
- **Nothing here blocks.** Findings are PASS/WARN/INFO and never touch the
  exit code. A backend-only consumer that never opens a PR is correctly
  configured without `pull_requests=read`. The probe is `class: 'machine'` in
  the doctor for the same reason: it reads account state, not repo state.
- **No token at all is an INFO, not a warning.** A consumer that does not talk
  to GitHub has not misconfigured anything.

#### The token-source trap

The section names the source it used — `GH_TOKEN` (shell export),
`GITHUB_TOKEN`, the repo `.env`, or `gh`'s keyring — and, when more than one
is present, compares their **identities** (via `GET /user`) rather than their
values, which are never printed:

```
[PASS] Token source  GH_TOKEN (shell export) — OAuth token
[PASS] Authenticated as  Lbstrydom  (OAuth scopes: gist, read:org, repo, workflow)
[WARN] Multiple GitHub tokens configured, and they are DIFFERENT accounts
       GH_TOKEN (shell export) -> Lbstrydom; `gh` keyring -> louis-strydom_wartsila
```

This exists because a consumer lost significant time to exactly this: the
repo `.env` held one token while `gh` silently used a *different* keyring
token with different permissions, and nothing ever compared the two — so
every hour of debugging went into permissions on the token that was not being
used. `gh`'s own precedence is `GH_TOKEN` > `GITHUB_TOKEN` > keyring; the
repo `.env` is invisible to it entirely.

To make the keyring answer honestly, `gh auth token` is invoked with
`GH_TOKEN`/`GITHUB_TOKEN` scrubbed from its environment — `gh` echoes those
back when set, which would make the two sources agree by construction and the
warning could never fire.

**When the split is deliberate**, declare it in the repo's `.env` rather than
learning to ignore the warning:

```bash
# accepted values: shell | dotenv | keyring
GH_TOKEN_SOURCE_EXPECTED=dotenv
```

This is a **checked declaration, not a mute**. While it holds, the finding drops
to INFO and the source line is annotated `[declared: …]` — so a live marker looks
different from one that was silently ignored, which is what a typo in the
variable *name* would otherwise produce. The day the declared source stops
winning, it warns *harder* than the generic case, naming the intent no longer
being met; an unrecognised *value* is reported as invalid rather than accepted as
an opt-out. The declaration governs which token this tooling uses and cannot
change `gh`'s own precedence, so the INFO still states that a bare `gh` command
runs as the keyring account unless the `.env` token is exported.

### Store reachability, and telling new developers how to get a store

`machine/store-reachability` gives the audit store its own verdict, so a store
nobody can reach stops looking like "the tooling is fine, it just has no
history":

| Verdict | Meaning | Status |
|---|---|---|
| `reachable` | a connection was made and `SELECT 1` answered | pass |
| `configured-but-unreachable` | a DSN is configured and the store did not answer (cause: unreachable, TLS, auth, …) | warn |
| `unconfigured (local-only)` | no DSN anywhere; the tooling runs local-only | warn |

It is a `machine` probe: it describes this developer's network and tunnel, so it
advises and never gates a push. The detail never carries a host or a DSN.

How to get a store on a private network is organisation-specific (access
approval, a cloud CLI, a tunnel), and upstream deliberately knows none of it. A
consumer commits **`.audit-loop/store-setup.json`** and the doctor prints it
whenever the verdict is not `reachable`:

```json
{ "check": "pwsh tools/audit-store/setup-audit-store.ps1 -DryRun", "docs": "tools/audit-store/README.md" }
```

Both keys are optional, each at most 300 characters, no control characters.
`check` is **printed for a human to run, never executed** by the doctor. A file
that is present but unusable is reported as such (never as absent), and the file
must be committed — `.audit-loop/` is not ignored wholesale, so it travels with
every clone.

#### A store that must never be queried from outside: `"upstreamReachable": false`

If your organisation's policy forbids any read of the store from outside it, say
so in the same file (alone, or beside `check` / `docs`):

```json
{ "upstreamReachable": false }
```

The upstream maintainer's fan-out (`upstream:queues`, `stores:drift`) then **never
queries** that consumer: it is listed as `unreachable-by-policy <alias>` on every
path, never counted as an empty queue, and never added to a total. The value must
be a JSON boolean; anything else (`"no"`, `0`) is a problem, never coerced, and
an unreadable or malformed file is treated as private (`policy-undeterminable`) —
a typo in a privacy declaration must not become a query of the store it protects.
If another consumer resolves to the same store, that store is refused as
`shared-with-policy-consumer` rather than read through the other consumer. Your
own `doctor` prints `upstream: unreachable-by-policy` so you can see the
declaration took effect. Absent or `true` behaves exactly as before.
