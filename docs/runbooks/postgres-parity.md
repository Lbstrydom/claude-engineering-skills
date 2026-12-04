# Postgres-Parity Store — Operations Runbook

> Operational detail for the `pg`-direct cloud learning store. The **design**
> rationale (the no-adapter decision, schema scope, privilege model, file plan)
> lives in [`docs/plans/postgres-parity.md`](../plans/postgres-parity.md);
> this file is the how-to. Stubbed from AGENTS.md to keep that file an invariant
> ledger, not a runbook.
>
> **Running the server yourself?** This file still owns connection strings,
> privileges, migrations and drift. For the container, the secret, the backup
> sidecar and the self-hosting traps, see
> [`self-hosted-store.md`](self-hosted-store.md).

The store talks to **Postgres directly via the `pg` driver** — no
`@supabase/supabase-js` / PostgREST layer. "Supabase-hosted vs self-hosted" is just
a connection string.

## Connecting

**Supabase-hosted:**

```
AUDIT_DB_URL=postgresql://postgres.<ref>:<password>@aws-1-<region>.pooler.supabase.com:5432/postgres
AUDIT_DB_SSL_MODE=no-verify       # Supabase poolers use an internal CA
```

- **Supabase Connect → Session pooler** (port 5432). Use Direct only if your network
  is IPv6-capable; the shared Session pooler is IPv4-friendly.
- Plan §2 R9 / §8 R9: do NOT use the Transaction pooler (port 6543) — it doesn't
  preserve server-side prepared statements and the `options=-c search_path=public`
  startup pin the `db/` seam relies on.

**Azure Database for PostgreSQL — Flexible Server:**

```
AUDIT_DB_URL=postgres://<role>:<password>@<name>.postgres.database.azure.com:5432/audit_loop
AUDIT_DB_SSL_MODE=require         # the server sets require_secure_transport = ON
```

- `sslmode=require` is mandatory — the server refuses plaintext connections.
- **No `NODE_EXTRA_CA_CERTS` needed.** Azure's chain is already in Node's
  bundled trust store — verified on Node 22.23 against PostgreSQL 18.4 with
  `rejectUnauthorized: true`. This is where Azure differs from Supabase, whose
  shared poolers use an internal CA and do need `no-verify`. Don't copy the
  Supabase setting across; `require` is both correct and stricter here.
- Access is IP-allowlisted per firewall rule, so a working DSN is **not**
  portable to another developer's machine. A connection that *hangs* is the
  firewall; a connection that reports a *certificate* error is not. Tell them
  apart before debugging the wrong one:

  ```powershell
  (Test-NetConnection -ComputerName <name>.postgres.database.azure.com -Port 5432).TcpTestSucceeded
  ```

  `False` → your IP needs adding by whoever owns the server.

**Plain / self-hosted Postgres** (localhost, Docker, RDS, Neon, Railway, …):

```
AUDIT_DB_URL=postgresql://postgres:<password>@localhost:5432/audit_loop
AUDIT_DB_SSL_MODE=disable         # localhost without TLS; `require` for TLS hosts
```

- Any Postgres 13+ works — Supabase-hosted vs self-hosted is just a connection
  string (the compat bootstrap manufactures the `auth` schema stub, the three
  Supabase roles, and the extensions the migrations reference; see below).
- Prerequisites: the **pgvector** package installed on the server (`vector` is
  the one extension that does NOT ship with stock Postgres — `pgcrypto` and
  `pg_trgm` come from `postgresql-contrib`), and a setup role with `CREATEROLE`
  + `CREATE EXTENSION` (the preflight aborts with a precise install hint when
  either is missing).
- Then bootstrap once: `node scripts/setup-postgres.mjs --migrate`.

## Privilege model (plan §2 / R2 H4 + R3 H3)

Two distinct roles, both single-tenant by design (a role's credential is the access
control — there are no separate read/write API keys). The single-DSN shape (one role
that owns the schema) and the owner + least-privilege-runtime split are both
supported; see *Two roles* below:

- **Setup role** (`scripts/setup-postgres.mjs`, one-time per fresh self-hosted DB) —
  needs `CREATEROLE` (to create the `anon`/`authenticated`/`service_role` stub roles)
  + `CREATE EXTENSION` on `pgcrypto`, `pg_trgm`, `vector`. The setup CLI preflights
  both and aborts with a precise message when absent. Managed-Postgres-without-
  `CREATEROLE` is an explicit v1-unsupported case (plan §10).
- **Runtime role** (the `pg.Pool` in [`scripts/lib/db/client.mjs`](../../scripts/lib/db/client.mjs))
  — owns the audit-loop objects, OR holds full DML + `EXECUTE` on the 9 RPCs +
  schema/sequence `USAGE` **plus `BYPASSRLS`** (see below).
  Ownership **bypasses RLS** — correct for the single-tenant
  store. On a Supabase project, `AUDIT_DB_URL` is the `postgres`-role string and
  naturally owns `public`.

### A non-owner runtime role needs `BYPASSRLS` (2026-08-23)

Full DML alone is not enough, and the failure is silent in the dangerous
direction: `SELECT` returns **zero rows** instead of erroring, so a
misconfigured role reads as an empty store rather than a broken one.

The store inherits RLS-enabled tables from its Supabase ancestry but carries
almost no policies. Measured on the Azure `audit_loop` store: **59 of 76 public
tables have `relrowsecurity = true` and zero policies**; the only 7 policies are
`TO public` on the `symbol_*` / `domain_summaries` tables. A role that neither
owns the table nor holds `BYPASSRLS` is default-denied across most of the schema.

`GRANT service_role TO <runtime role>` does **not** fix this — the compat
bootstrap creates `service_role` with `rolbypassrls = false`, and no policy names
it. Grant the attribute on the role itself:

```sql
CREATE ROLE audit_app WITH LOGIN BYPASSRLS PASSWORD '<strong password>';
```

A `CREATEROLE` role can confer `BYPASSRLS` only when it holds the attribute
itself (PG 16+) — an Azure server admin does. Verify before trusting a new role:

```sql
SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user;
```

### Two roles: an owner and a least-privilege runtime role (supported)

For an organisation whose policy forbids handing developers an owner credential,
split the single DSN in two. **This shape is supported** — a consumer ran the
full suite of store operations on it (2026-11-20 field report) — and it is the
shape the sections above already point at:

| Role | Holds | Used by |
|---|---|---|
| **owner** (`audit_owner`) | owns the database and every object in `public`; may `CREATE` in it | `setup-postgres.mjs --migrate` only, via a one-command shell override — never in a repo `.env` |
| **runtime** (`audit_app`) | `BYPASSRLS`; DML on tables, `USAGE`/`SELECT` on sequences, `EXECUTE` on functions; **no** `CREATE` | every tool invocation, via `AUDIT_DB_URL` |

```sql
-- As an administrator, once per database.
CREATE ROLE audit_owner WITH LOGIN PASSWORD '<strong password>';
CREATE DATABASE audit_loop OWNER audit_owner;
CREATE ROLE audit_app WITH LOGIN BYPASSRLS PASSWORD '<strong password>';

-- Connected to audit_loop:
GRANT CONNECT ON DATABASE audit_loop TO audit_app;
GRANT USAGE ON SCHEMA public TO audit_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES    IN SCHEMA public TO audit_app;
GRANT USAGE, SELECT                  ON ALL SEQUENCES IN SCHEMA public TO audit_app;
GRANT EXECUTE                        ON ALL FUNCTIONS IN SCHEMA public TO audit_app;

-- The line that is easy to forget: objects a FUTURE migration creates.
ALTER DEFAULT PRIVILEGES FOR ROLE audit_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES    TO audit_app;
ALTER DEFAULT PRIVILEGES FOR ROLE audit_owner IN SCHEMA public
  GRANT USAGE, SELECT                  ON SEQUENCES TO audit_app;
ALTER DEFAULT PRIVILEGES FOR ROLE audit_owner IN SCHEMA public
  GRANT EXECUTE                        ON FUNCTIONS TO audit_app;
```

**Why `FOR ROLE audit_owner` is the whole point.** `ALTER DEFAULT PRIVILEGES`
without it applies to objects created by *the role that ran the statement* — the
administrator — so migrations run later as `audit_owner` create tables the runtime
role cannot read, and the first symptom is a permission error (or, without
`BYPASSRLS`, zero rows) one migration after the setup "worked". The `GRANT … ON ALL
…` lines cover what exists now; the default privileges cover what is coming.

Two properties to know. `CREATE OR REPLACE FUNCTION` preserves a function's ACL,
but **changing its argument list creates a different function**, which receives the
default privileges above rather than the old one's grants. And the runtime role
cannot apply migrations (`42501`): that is the boundary working — see
*Migrations need the admin DSN* below and
[`migration-credentials.md`](../../skills/ship-checked/references/migration-credentials.md).

Verify, never assume:

```sql
SELECT rolbypassrls FROM pg_roles WHERE rolname = 'audit_app';                    -- must be true
SELECT has_table_privilege('audit_app', 'public.audit_repos', 'SELECT');          -- must be true
SELECT defaclrole::regrole, defaclobjtype FROM pg_default_acl;                    -- audit_owner rows for r, S, f
```

After the next migration, repeat the second query against a table it created.

### Migrations need the admin DSN

Once the runtime role is genuinely least-privilege it has no `CREATE` on
`public`, so `setup-postgres.mjs --migrate` fails with `permission denied for
schema public`. That is the boundary working, not a fault. Shell env beats
`.env` in the loader, so override for migration runs without editing any file:

```bash
AUDIT_DB_URL="postgres://<admin>:<password>@<host>:5432/audit_loop" \
AUDIT_DB_SSL_MODE=require \
node scripts/setup-postgres.mjs --migrate
```

## Setup recipe

| What | Command |
|---|---|
| Fresh self-hosted Postgres → ready for the audit-loop | `AUDIT_DB_URL=… node scripts/setup-postgres.mjs --migrate` |
| Pre-provisioned Supabase project → seed the migration ledger without replay | `AUDIT_DB_URL=… node scripts/setup-postgres.mjs --adopt` |
| Privilege preflight only (no DDL) | `AUDIT_DB_URL=… node scripts/setup-postgres.mjs --preflight-only` |
| Compat-bootstrap only (no migrations) | `AUDIT_DB_URL=… node scripts/setup-postgres.mjs --bootstrap-only` |

**`--migrate` and `--adopt` refuse a migration file git does not track** (`scripts/lib/migration-ownership.mjs`; asked of
`git ls-files`, so a file hidden by `.git/info/exclude` is still named). Incident 2026-11-20: three untracked
`reconcile_local_schema_drift` files on a mirror replaced three unique keys with `model` variants and bandit / false-positive
writes failed silently for two weeks. The refusal names the files; delete them or `git add` them. git unable to answer
(no work tree, git missing) fails closed the same way. The human-typed override is `--allow-untracked-migrations`.
`--check-drift` reports such files as `untracked migration file present` (exit 1), never as clean. Only the git-owned
`supabase/migrations/` layout is checked: a consumer's synced `.audit-loop/migrations/` is untracked by design. Migration
`20261123130000_restore_original_unique_keys_after_local_reconcile` repairs a store already hit (no-op on a healthy one).

`--adopt` mode diffs the live schema against
[`tests/fixtures/expected-schema.json`](../../tests/fixtures/expected-schema.json) across
10 catalog categories (tables / functions / views / policies / constraints / indexes
/ triggers / sequences / extensions / grants). Any drift aborts with a per-category
diff so the operator decides.

**Physical column layout is normalised out of that diff, deliberately.**
`information_schema.columns.ordinal_position` is pg `attnum` — column *history*,
not schema: a dropped column leaves a permanent hole in the numbering of every
column that outlives it. So the fixture (a replay of the migration sequence)
holds `refresh_runs` at `1-5, 12-21`, while a store created from final-state DDL
— a dump restore, a snapshot bootstrap, i.e. exactly the population `--adopt`
exists for — holds the same columns at `1..15`. Both are conformant, and before
2026-09-05 the second aborted as "drift" (upstream report 8174dc51, measured on
store `d5a9d07b91225a93`). `denseRankColumnPositions` re-ranks both sides to a
dense `1..N` before diffing, so what stays asserted is **relative** column order
(which `SELECT *` and a column-list-less `INSERT` expose) and what is discarded
is drop history. A `tables` diff therefore prints `column_position`, a rank —
do not chase it against `pg_attribute`, and never "resolve" an ordinal-only
difference by regenerating the fixture against the store that differs.

## Local disposable test container

`scripts/db-test-container.mjs` runs an ephemeral local Docker Postgres
(`DB_TEST_IMAGE`, a digest-pinned `pgvector/pgvector` pg16 image, identical to
`.github/workflows/postgres-parity.yml`'s `db-suite` service container) so the destructive DB integration suites and
`tests/fixtures/expected-schema.json` regeneration are runnable locally —
not just in CI. Root cause: after the 2026-07-14 production wipe (INC-002),
`assertDisposableDbUrl` refuses to run these suites against anything but a
genuinely disposable DSN, so in practice they only ran in CI before this
existed. See the `local-db-test-container` plan under `docs/plans/` or
`docs/completed/` for the full design and audit trail.

```
npm run db:local              # full CI-mirror suite run (migrate → schema-diff → drift-justification → destructive trio → contract)
npm run db:local:regen        # migrate → regenerate tests/fixtures/expected-schema.json in place
node scripts/db-test-container.mjs up    # start + migrate, leave running (prints both DSN forms) — for manual psql/debugging
node scripts/db-test-container.mjs down  # idempotent teardown
```

Flags: `--keep` (skip teardown after `suites`/`regen-schema`), `--port <n>`
(default `5433` — escape hatch for a local port conflict).
The disposable container has no TLS: the runner disables SSL for its readiness
connection and sets `PGSSLMODE=disable` for its test subprocesses, regardless
of an inherited libpq SSL mode. It does not change the parent environment.

**The test image is pinned by digest — upgrade it deliberately.** On
2026-10-01 the floating `pgvector/pgvector:pg16` tag moved from pgvector 0.8.6
to 0.8.7; every CI run then failed "Verify schema matches the committed
manifest" on `extensions` (so no DB suite ran), while `db:local` stayed green
on a cached 0.8.6. The fixture records `pg_extension.extversion`, so it is a
pure function of committed source only if the image is too. Exact tags such as
`0.8.7-pg16` are themselves republished on Postgres minor rebuilds, so only a
digest is immutable. `tests/db-test-container.test.mjs` enforces both the
digest shape and that the workflow's service `image:` equals `DB_TEST_IMAGE`.
Do **not** relax `diffSchemas` to ignore extension versions — a patch bump
ships an upgrade script that can change the extension's SQL surface, which is
exactly what the fixture exists to record. To upgrade:

1. Resolve the new index digest: `docker buildx imagetools inspect pgvector/pgvector:0.8.8-pg16`
   (substitute the real tag).
2. Set it in **both** `DB_TEST_IMAGE` (`scripts/db-test-container.mjs`) and the
   `db-suite` service `image:` in `postgres-parity.yml`.
3. `docker pull` that reference, then `npm run db:local:regen`, and commit the
   regenerated fixture in the same PR.

**Why `AUDIT_DB_URL` is absent from the destructive step.** The container's
DSN (`postgresql://postgres:postgres@127.0.0.1:<port>/postgres`) always
passes `assertDisposableDbUrl` on its own merits (loopback host, never a
Supabase host). But the guard *also* rejects a test URL identical to the
real `AUDIT_DB_URL` — so if an operator-exported `AUDIT_DB_URL` were
inherited into the destructive-suite child process, it could accidentally
equal the container DSN and false-positive the guard. The CLI actively
**deletes** `AUDIT_DB_URL` from that step's env (not merely omits it) so
the guard's equality check stays meaningful, exactly mirroring the CI
workflow's own env split (see the comment at
`.github/workflows/postgres-parity.yml:106-114`).

**Docker unavailable / wedged.** The CLI fails loud on a bad `docker
version` preflight rather than attempting any repair — see the WSL/Docker
wedge recovery recipe in project memory (`taskkill wsl.exe` zombies, cycle
the `WSLService` Windows service, restart `com.docker.service`) if
`docker version` itself hangs or errors.

## Migration-drift detection

The `audit_loop_migrations` ledger (created on first `--migrate` or `--adopt`) records
which `supabase/migrations/*.sql` files have been applied to the live DB. Drift =
source files committed but not applied (or applied but later edited). Detect via:

```
AUDIT_DB_URL=… node scripts/setup-postgres.mjs --check-drift              # human report
AUDIT_DB_URL=… node scripts/setup-postgres.mjs --check-drift --format json # CI/script
```

Exit codes: `0` clean (no drift OR `AUDIT_DB_URL` unset), `1` drift, `2` hard error,
`3` needs bootstrap (ledger table missing), `4` `--live` requested but unmeasured.

### `--live` — the drift the ledger cannot see

A ledger with zero pending migrations says nothing about whether an object those
migrations created still exists. A consumer store lost `bandit_arms_unique`
out-of-band (2026-09-26); every audit then logged a 42P10 lost write while
`--check-drift` read clean. `--check-drift --live` additionally captures the live
`pg_constraint` / `pg_indexes` rows (the same `captureLiveSchema` `--adopt` uses)
and diffs them against the expected-schema manifest
(`tests/fixtures/expected-schema.json` here, `.audit-loop/expected-schema.json`
in a consumer):

- **In scope**: PRIMARY KEY + UNIQUE constraints (what an `ON CONFLICT` resolves
  against) and every index. FOREIGN KEY / CHECK are out of scope — their
  definitions legitimately differ between hosted and self-hosted stores.
- **missing / altered** expected objects → drift (exit 1), each with the exact
  repair statement (`ALTER TABLE ... ADD CONSTRAINT ...` / `CREATE INDEX ...`)
  derived from the expected definition. **Printed, never applied.**
- **extra** objects (a consumer's own) → reported for context, never a failure.
- **manifest absent** → `measured:false` + exit 4, never a clean pass.

Read-only. `npm run stores:drift` passes `--live` for every store it reaches.

### Drift categories — `eol-legacy` vs `shaMismatch`

A ledger hash that doesn't match its source file is one of two very different
things, and the report separates them:

| Category | Meaning | Fix |
|---|---|---|
| `eol-legacy` | The row holds the **pre-canonicalization CRLF hash of the same committed content**. Benign line-ending artifact, not an edit. | `--repair-eol` (below) |
| `shaMismatch` | Anything else — a committed migration really was edited after apply. | Hard failure. Investigate; migrations are append-only. |

**Why this split exists.** Migration hashes are computed over
**LF-canonicalized bytes** (`canonicalizeMigrationBytes` — folds `0x0D 0x0A` to
`0x0A`, touching no other byte, not even a lone `CR`). Before that, hashing raw
bytes made the tamper guard *also* a checkout-mode guard: a migration applied
from a CRLF working tree recorded a CRLF hash, so **every clean LF clone
false-aborted** with "previously applied with a different SHA256". Observed
2026-07-14 on `20260521120000_persona_test_candidates.sql`, whose file was
never edited — the `.gitattributes eol=lf` pin simply landed after it was first
checked out. Canonicalizing makes checkout mode permanently irrelevant while
leaving the guard exactly as strict for real content edits.

A historical file with **mixed** endings cannot be reconstructed to the single
all-CRLF representation and is therefore classified `shaMismatch`, requiring
manual investigation — deliberately fail-closed.

### Repairing `eol-legacy` rows

```
AUDIT_DB_URL=… node scripts/setup-postgres.mjs --repair-eol --dry-run   # list candidates
AUDIT_DB_URL=… node scripts/setup-postgres.mjs --repair-eol             # rewrite them
```

Rewrites **only** `eol-legacy` rows to the canonical hash. Safety properties:
holds the migration advisory lock (a concurrent `--migrate` cannot interleave);
runs in **one transaction**; each row is a **compare-and-swap** on the exact hash
observed at classification, so a row that changed underneath aborts the whole
transaction rather than overwriting a hash the tool never inspected; idempotent.
A true `shaMismatch` is never touched.

> This replaces the old advice to hand-`UPDATE audit_loop_migrations.sha256` for
> this class. A manual UPDATE cannot distinguish a line-ending artifact from a
> real edit, so it trained operators to override the tamper guard by reflex.

Surfaced two ways:

- **Weekly, via the local maintenance replica** (`maintenance-checks.mjs`
  `migration-drift`): the Actions workflow (`migration-drift.yml`, cron Mondays
  09:45 UTC + push-on-migration, sticky issue labelled `migration-drift`) was
  **deleted 2026-09-13** — GitHub-hosted runners cannot reach the NAS store, so
  every run had skipped on `AUDIT_DB_URL not set` and exited 0. Sticky issue #61
  (2026-07-24) predates that and cannot auto-close; close it by hand.
- **Pre-push (operator self-service)**: optional, requires you to paste the snippet
  below into your source-repo `.git/hooks/pre-push`. CI is the primary gate; this is
  just a faster local-feedback loop.

**One-time bootstrap** when the live DB hasn't been ledger-tracked before:

| Step | Command | Effect |
|---|---|---|
| 1 | Manually apply any outstanding migrations through the Supabase dashboard SQL editor. | Brings live schema to parity with `tests/fixtures/expected-schema.json`. One-time pain. |
| 2 | `AUDIT_DB_URL=… node scripts/setup-postgres.mjs --adopt` | Strict full diff. On match → ledger is seeded with all source migrations. On drift → aborts with a per-category diff. |
| 3 | `AUDIT_DB_URL=… node scripts/setup-postgres.mjs --check-drift` | Confirm clean. Exit 0 = ledger == source. |

**Going forward** — use `node scripts/setup-postgres.mjs --migrate` for every new
migration. It's idempotent (sha256-skip) and keeps the ledger current. The dashboard
becomes a break-glass tool, not the default path.

**Pre-push self-service snippet** — paste into source-repo `.git/hooks/pre-push`:

```bash
# managed-by: migration-drift-detector — operator self-service drift check
# Only fires when AUDIT_DB_URL is set; advisory only, never blocks.
# Git hooks already cwd to the repo root, so no cd or $REPO_ROOT needed.
if [ -f "package.json" ] && [ -n "$AUDIT_DB_URL" ]; then
  echo "→ Migration-drift check..."
  DRIFT_EXIT=0
  node scripts/setup-postgres.mjs --check-drift || DRIFT_EXIT=$?
  case "$DRIFT_EXIT" in
    0) ;;  # clean — silent pass
    1) echo "⚠  migration-drift detected — push continues, but recover with:"
       echo "     node scripts/setup-postgres.mjs --migrate" ;;
    3) echo "⚠  audit_loop_migrations ledger missing — bootstrap with:"
       echo "     node scripts/setup-postgres.mjs --adopt" ;;
    *) echo "⚠  drift check infra error (exit $DRIFT_EXIT) — push continues" ;;
  esac
fi
```

**Break-glass** — if `--migrate` fails on a non-idempotent migration, the fix is to
make the source file idempotent (`IF NOT EXISTS` / `DROP ... IF EXISTS`), commit,
retry. Do NOT use the dashboard as a routine fallback — that re-introduces the
silent-drift bypass this detector exists to eliminate.

If a hot-fix genuinely requires the dashboard, record the apply atomically to
preserve the ledger contract:

```bash
# Step 1: compute the canonical sha (cross-platform — uses the same
# implementation as scripts/setup-postgres.mjs::sha256).
SHA="$(node -e "console.log(require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync(process.argv[1])).digest('hex'))" supabase/migrations/<filename>.sql)"

# Step 2: dashboard SQL editor — migration body + ledger insert in the
# SAME transaction. Both succeed or both roll back.
BEGIN;
  -- paste the migration SQL here
  INSERT INTO audit_loop_migrations (filename, sha256)
    VALUES ('<filename>.sql', '<PASTE $SHA FROM STEP 1>')
    ON CONFLICT (filename) DO UPDATE SET sha256 = EXCLUDED.sha256, applied_at = now();
COMMIT;

# Step 3: verify clean
AUDIT_DB_URL=… node scripts/setup-postgres.mjs --check-drift
```

## Shared cloud config for consumer repos

`AUDIT_DB_URL` and the LLM API keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`,
`ANTHROPIC_API_KEY`) are **shared across all consumer repos** using this bundle — same
store, same accounts. Rather than duplicating them in each repo's `.env`,
the loader supports a per-user shared file at **`~/.audit-loop.env`** that consumers
auto-inherit.

**Loader precedence** (configured in [scripts/lib/config.mjs](../../scripts/lib/config.mjs)):
1. cwd / git-root `.env` — wins on overrides. Repo-specific values live here.
2. `~/.audit-loop.env` — fallback for any var not set above. Shared secrets.

Loader is silent when the shared file is absent. First time it loads variables you'll
see one stderr line: `[config] loaded shared cloud config from ~/.audit-loop.env
(sets: AUDIT_DB_URL, OPENAI_API_KEY)`.

**Setup**:

```bash
# From your source claude-engineering-skills repo (where .env has the canonical DSN):
npm run setup:cloud
#  → prompts "Create ~/.audit-loop.env from this repo's .env? (Y/n)"
#  → writes the file with chmod 0600 (POSIX) atomically

# Subsequent runs (idempotent; reconciles against source .env):
npm run setup:cloud
#  → "shared cloud config: ~/.audit-loop.env — in sync with source repo .env"
#    OR "Update ~/.audit-loop.env? (with delta preview)"
npm run setup:cloud -- --yes        # non-interactive (CI)
npm run setup:cloud -- --dry-run    # preview, no write
```

**Updating after rotation**: when you edit `AUDIT_DB_URL` (or any shared var) in
source `.env`, the next `npm run sync` detects the divergence and prompts with the
specific delta (e.g. `AUDIT_DB_URL host: aws-1-eu-west-2 → aws-1-us-east-1`). Skip
with `npm run sync -- --no-prompt` (CI). The prompt also skips when not running in a
TTY.

**From a consumer repo**: any cloud-aware command (arch:refresh, audit-loop,
persona-test) automatically inherits the shared config. When `[learning] Cloud store
not configured` warns, the message itself points at `npm run setup:cloud` for
recovery.

**What lives where**:

| File | Holds | Wins on conflict |
|---|---|---|
| consumer repo `.env` | repo-specific (`PERSONA_TEST_REPO_NAME`, custom overrides) | Yes (override:false) |
| `~/.audit-loop.env` | shared secrets (DSN, LLM keys) | Fallback only |
| source repo `.env` | canonical for shared secrets (the file `setup:cloud` reads from) | n/a (consumers don't load it) |

**Opt-out**: don't run `setup:cloud`. The file never gets created; consumer repos that
need cloud just set `AUDIT_DB_URL` in their own `.env` directly. Public-repo safety —
the file lives in `os.homedir()`, never in any git tree.

**Current topology** (2026-08-23): the shared file points every consumer repo at
the self-hosted NAS store (see
[`self-hosted-store.md`](self-hosted-store.md)). One repo — `storyline` — is
deliberately pinned to a separate Azure Postgres store by a repo-local
`AUDIT_DB_URL`, so its telemetry stays out of the shared learning corpus. The
legacy Supabase audit project is gone; `SUPABASE_AUDIT_*` keys still lying around
in consumer `.env` files are dead config read by no runtime code.

**Pinning one repo to a different store**: set `AUDIT_DB_URL` **and**
`AUDIT_DB_SSL_MODE` in that repo's own `.env`. The loader treats the DB vars as
one bundle keyed by DSN provenance — when a higher-precedence layer supplies a
DSN, the shared layer contributes **none** of the DB-group keys. So a repo-local
DSN can never be silently paired with the shared file's SSL mode; setting only
the URL and inheriting the mode is impossible by design. Set both or neither.

## Prerequisites

- Postgres 13+ (uses `gen_random_uuid()` built-in; `pgcrypto` is the fallback for
  older versions, installed by the compat-bootstrap).
- Extensions installed at the OS level: `vector` (pgvector), `pg_trgm`, `pgcrypto`.
  The setup-CLI preflight reports missing packages with an install hint
  (`apt-get install postgresql-<ver>-pgvector` etc.).

## Why the schema is `public`-only

v1 hard-wires `public`. Plan §2 "Schema scope" + the audit at
[`docs/plans/postgres-parity-schema-coupling.md`](../plans/postgres-parity-schema-coupling.md):
4 migrations qualify `public.<table>` inside `publish_refresh_run` and 11
`SECURITY DEFINER` functions pin `search_path = pg_catalog, public`. Arbitrary-schema
support is §10 Out of Scope until that audit pass is re-run.

## Incident: `AUDIT_DB_TEST_URL` safety gate (2026-07-14)

**What happened**: `tests/db-setup.test.mjs` and `tests/db-withtx.test.mjs`'s
integration suites (env-gated on `AUDIT_DB_TEST_URL`) swap `AUDIT_DB_URL =
AUDIT_DB_TEST_URL` for their duration and run `DROP SCHEMA public CASCADE` in
`beforeEach` to reset between test cases. The only gate was "is
`AUDIT_DB_TEST_URL` **set**" — never "is it actually a disposable database".
Whoever ran these tests had `AUDIT_DB_TEST_URL` resolving to the real
production DSN (exact process never pinned down). Result: the shared
Supabase project (`uahjjdelnnpfmaqjrwoz`, "Audit-loop" — the store behind all
three repos: claude-engineering-skills, wine-cellar-app, ai-organiser) was
wiped from ~30 tables down to one leftover `drift_test` table.

**Root-caused, not guessed**: pulled the raw Postgres logs (Supabase
`get_logs` service=postgres) and found the exact statement sequence —
`DROP SCHEMA IF EXISTS public CASCADE` → `CREATE SCHEMA public` → `GRANT ALL`
→ rebuild, repeated once per integration test case (matching
`db-setup.test.mjs`'s own documented test list: fresh-apply, idempotent
re-apply, sha256-mismatch, adopt-mode ×2), cut off right after the LAST test
(`"detects when live has a table the manifest does not"`) created
`CREATE TABLE drift_test (id int PRIMARY KEY)` — the run stopped there,
before any later step could restore the schema. A confirmed direct `pg`
query (bypassing all tooling) showed exactly 1 table (`drift_test`) in
`public` at discovery time — not a connection/tooling artifact.

**Impact — data is gone, schema is not**: the schema is fully recoverable
(migrations are deterministic and committed — restored same-day via
`node scripts/setup-postgres.mjs --migrate`, 61/61 applied cleanly, back to
69 tables). The **data** — every `audit_runs`/`audit_findings`/
`bandit_arms`/`false_positive_patterns`/`debt_entries`/persona/
tiered-shadow-observation/`model_eval_runs`/`learning_decisions` row across
all three repos — is permanently lost unless Supabase Point-in-Time Recovery
is later used (the operator explicitly chose "restore schema now, accept the
data loss" over checking PITR first).

**Fixed same day**: `scripts/lib/db/client.mjs::assertDisposableDbUrl(testUrl,
{productionUrl})` — both suites' `before()` hooks now call it BEFORE any pool
reset or connection. Rejects (a) any Supabase-hosted host
(`*.supabase.co`/`*.supabase.com` — a genuine disposable test DB is never
Supabase-hosted in this repo's design, it's a local/container Postgres) and
(b) a test URL identical to the real `AUDIT_DB_URL`, even on a non-Supabase
host (catches a same-database copy-paste that isn't Supabase at all).
Regression-guarded in
[`tests/db-dsn-validation.test.mjs`](../../tests/db-dsn-validation.test.mjs).
**Live-repro-verified, not just unit-tested**: exporting `AUDIT_DB_TEST_URL`
to the real production DSN and re-running `db-setup.test.mjs` now fails the
`before()` hook immediately — all 5 subtests in that describe block show
`cancelled` (never ran), zero destructive queries issued. Full suite green
(5274 tests, 0 fail) after the fix.

**A stray `drift_test` table remains in production** (harmless leftover from
the incident) — not dropped without separate explicit confirmation.

### Correction (2026-08-08): the fix above was a DENYLIST, and it went inert

The same-day fix rejected *Supabase-hosted* hosts. That rested on the guard's
own docstring — *"this repo has exactly one Supabase project, and it is always
production"* — which the **NAS cutover falsified the same day**, leaving both
guards inert against the new production store. It bit within hours: the
`generate-expected-schema.mjs` fixture was regenerated from production with no
warning, producing 9 wrong `ordinal_position` values (a restored DB renumbers
`attnum` past `DROP COLUMN` tombstones; a fresh replay does not).

`isDisposableDbHost` / `assertDisposableDbUrl` are now an **ALLOWLIST of
loopback hosts**, failing CLOSED. **Never re-express this as "not $VENDOR"** — a
denylist of production hosts is only as current as the last infra change,
whereas an allowlist is a property of what *disposable* means. For the same
reason, production identity is compared as **host + port + database**, not as a
DSN string: `?sslmode=disable` defeats string equality. There is deliberately no
env escape hatch.

They guard the `db-setup` / `db-withtx` suites (which `DROP SCHEMA public
CASCADE`) and the schema fixture. **Regenerate that fixture only from a fresh
replay** — `npm run db:local:regen`, never from a restored or production DB.

### The jsonb write seam — do NOT hand-`JSON.stringify` a jsonb column

node-postgres binds a raw JS array as a Postgres **ARRAY literal**, which a
`jsonb` column rejects (`22P02`) when non-empty and silently stores as `{}` when
empty. That was the M3 supabase-js→pg regression: PostgREST used to JSON-
serialize bodies implicitly, and nothing replaced it.

The db-layer write builders ([`scripts/lib/db/query.mjs`](../../scripts/lib/db/query.mjs)
`serializeWriteParam`) now auto-JSON-serialize a plain array bound to ANY column
on the INSERT / UPSERT / UPDATE-SET path. So:

- **Pass jsonb values raw** — the seam handles them.
- A genuine Postgres array column (`text[]`, `int[]`) opts **out** with
  **`pgArray(value)`**, so its array stays a literal.
- WHERE predicates are **not** serialized; array equality stays raw.

The asymmetry is deliberate and worth knowing: a jsonb writer that forgets is
safe, while a `text[]` writer that forgets `pgArray()` fails **loudly**. Guard:
[`tests/store-jsonb-array-serialization.test.mjs`](../../tests/store-jsonb-array-serialization.test.mjs).
The `/audit-code` backend pass additionally flags raw-array-to-jsonb, silent
DB-write error-swallow, and unverified write success (RLS / 0-row) as HIGH.

**Follow-on consequence — the architectural-memory symbol index is also
empty.** `symbol_index`/embeddings live in the same wiped database. An
incremental `npm run arch:refresh` after the restore only rebuilds files
touched since the last commit (10 symbols), which would shrink the committed
`docs/architecture-map.md` from ~4,460 lines to ~36 if staged — reverted,
not shipped. **`npm run arch:refresh:full` is needed as a separate follow-up**
(a full repo re-index, non-trivial embedding/summarisation cost) before
`get-neighbourhood`/`compute-target-domains`/the architecture map are
trustworthy again.

---

## Incident: a schema error read as an empty result (2026-09-05)

Three read paths selected `refresh_runs.commit_sha` — a column the table has never
had. It has `walk_start_commit`; `walk_end_commit` was dropped in
`20260721150000`. Each call threw SQLSTATE **42703**, and each `catch { return
null }` turned that into the *same value a legitimately-empty read returns*:

- `getActiveSnapshot` answered "no snapshot" for every healthy repo.
- `getFreshImportersOrNull`'s freshness cache **never hit once in its entire
  history** — an always-fallback wearing a working cache's clothes.

Worse, the `getRefreshRun` allowlist *named eight phantom columns*, which inverted
the gate: instead of a clear "unknown column" throw, it waved the caller through
into the silent 42703.

**The fixes, all three pinned.** `isSchemaFaultSqlstate` / `describeSchemaFault`
([db/errors.mjs](../../scripts/lib/db/errors.mjs)) make a read-path catch **degrade
loudly**, naming the SQLSTATE and the remedy; the allowlist is checked against the
committed schema fixture so it cannot rot.

**The question to ask of any catch around a query**: *can a broken query and an
absent row leave here as the same value?*

**Why five audit rounds and two Gemini gates missed it.** Every unit test exercised
the pure decision, never the query — the pure tests passed throughout the entire
period the cache was dead. So **split the decision out AND put one assertion on a
real Postgres**.

---

## The durable-write registry — how the writer set is derived

`npm test` derives the writer set from **every module under
`scripts/lib/store/**`** over the verb set
`record|sync|upsert|save|persist|write|delete|retire|mark`. A new write-shaped
export must therefore be registered or exempted **with a reason**.

That derivation is the point. Before 2026-08-12 the check named two modules
explicitly, so a writer in a third was *unrepresentable* to it — not merely
unlisted. Iterating the filesystem is the only side that can see a module no list
mentions.

**Spill-eligibility requires a declared `rowKey` backed by a real DB constraint.**
A logical key is not an `ON CONFLICT` target; a PARTIAL unique index answers
`42P10`.

[audit-store-writers.mjs](../../scripts/lib/audit-store-writers.mjs) is the
registry's ONLY bootstrap, so both the orchestrator and `cross-skill.mjs
write-spill` must import it.
