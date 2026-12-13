#!/usr/bin/env node
/**
 * @fileoverview Generate `tests/fixtures/expected-schema.json` from a
 * pristine fully-migrated Postgres database. Drives adopt-mode in M2's
 * `setup-postgres.mjs` rewrite (plan §0 prereq #4, §7 P2, R3/M3).
 *
 * Captures everything adopt-mode needs to detect drift:
 *  - tables (columns, defaults, NOT NULL, identity sequences)
 *  - functions (name, args, return type, security)
 *  - views (name, definition)
 *  - policies (table, name, roles, USING/WITH CHECK expressions)
 *  - constraints (PK / FK / UNIQUE / CHECK)
 *  - indexes (name, def)
 *  - triggers (name, table, timing, event, function)
 *  - sequences (name, owned-by column)
 *  - extensions (name, version)
 *  - grants (object, grantee, privilege)
 *  - owners (object → role)
 *
 * Connection: `AUDIT_DB_URL` (same env the runtime uses; plan §2 connection
 * model). The DSN must point at a database where ALL `supabase/migrations/*.sql`
 * have applied successfully — typically a fresh `supabase start` stack or a
 * disposable test DB.
 *
 * Usage:
 *   AUDIT_DB_URL=postgresql://… node scripts/postgres-parity/generate-expected-schema.mjs \
 *     --out tests/fixtures/expected-schema.json
 *
 * The output is JSON sorted deterministically (stable diff). Re-run after
 * every new migration; the produced file is committed.
 *
 * "Pristine fully-migrated" above is a claim about the MIGRATION LEDGER, not
 * about physical layout. The captured `ordinal_position` is pg `attnum`, so it
 * records the reference DB's column history: replaying `20260721150000`'s
 * six-column drop leaves `refresh_runs` at `1-5, 12-21`, while a DB created
 * from final-state DDL (a dump restore, a snapshot bootstrap) holds the same
 * columns at `1..15`. Both are conformant. adopt-mode therefore normalises the
 * field to a dense 1..N rank on BOTH sides before diffing
 * (`denseRankColumnPositions` in `setup-postgres.mjs`), which is what makes
 * this fixture portable across differently-provisioned stores — do not
 * "fix" an attnum difference by regenerating the fixture against the store
 * that differs. Upstream report 8174dc51.
 *
 * @module scripts/postgres-parity/generate-expected-schema
 */

import '../lib/help-guard-run.mjs'; import '../lib/load-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertRepoRoot } from '../lib/assert-repo-root.mjs';
import { atomicWriteFileSync } from '../lib/file-io.mjs';
import { isInvokedAsScript } from '../lib/cli-entry.mjs';
import { SHARED_CATALOG_QUERIES } from '../lib/db/live-catalog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const DEFAULT_OUT = path.join(REPO_ROOT, 'tests', 'fixtures', 'expected-schema.json');

// ── Catalog queries ────────────────────────────────────────────────────────
// Every query is scoped to `schemaname = 'public'` — v1 supports `public`
// only (plan §2 "Schema scope"). The single exception is `auth.users` and
// `auth.uid()` which are non-core deps we expect to find in adopt-mode on
// Supabase; the compat-bootstrap inventory (M0 #1 doc) already enumerates them.

const QUERIES = {
  tables: SHARED_CATALOG_QUERIES.tables,

  functions: SHARED_CATALOG_QUERIES.functions,

  views: SHARED_CATALOG_QUERIES.views,

  policies: SHARED_CATALOG_QUERIES.policies,

  constraints: SHARED_CATALOG_QUERIES.constraints,

  indexes: SHARED_CATALOG_QUERIES.indexes,

  triggers: SHARED_CATALOG_QUERIES.triggers,

  sequences: `
    SELECT
      c.relname AS sequence_name,
      -- deptype 'a' (auto) is a legacy serial's ownership; deptype 'i'
      -- (internal) is what GENERATED ... AS IDENTITY uses. Both must be
      -- checked or an identity column's owning sequence resolves to null
      -- here (audit R1-M17, found while adding identity-column capture).
      (SELECT attrelid::regclass::text || '.' || attname
        FROM pg_attribute
        WHERE attrelid = (SELECT refobjid
                          FROM pg_depend
                          WHERE objid = c.oid AND deptype IN ('a', 'i') LIMIT 1)
          AND attnum = (SELECT refobjsubid
                        FROM pg_depend
                        WHERE objid = c.oid AND deptype IN ('a', 'i') LIMIT 1)) AS owned_by
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'S' AND n.nspname = 'public'
    ORDER BY sequence_name
  `,

  extensions: `
    SELECT extname AS extension_name, extversion AS version
    FROM pg_extension
    ORDER BY extension_name
  `,

  grants: `
    SELECT
      grantee,
      table_schema || '.' || table_name AS object,
      string_agg(privilege_type, ',' ORDER BY privilege_type) AS privileges
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
    GROUP BY grantee, table_schema, table_name
    ORDER BY object, grantee
  `,

  owners: `
    SELECT
      c.relname AS object_name,
      c.relkind AS object_kind,
      pg_get_userbyid(c.relowner) AS owner
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm', 'S')
    ORDER BY object_kind, object_name
  `,
};

// ── Runner ─────────────────────────────────────────────────────────────────

async function main() {
  assertRepoRoot(import.meta.url);
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outArg = outIdx >= 0 ? args[outIdx + 1] : undefined;
  if (outIdx >= 0 && (!outArg || outArg.startsWith('--'))) {
    process.stderr.write('--out requires a file path argument.\n');
    process.exit(2);
  }
  const outPath = outArg ?? DEFAULT_OUT;

  if (!process.env.AUDIT_DB_URL) {
    process.stderr.write(
      'AUDIT_DB_URL is not set.\n' +
      'Run against a fully-migrated database — typically a local `supabase start` stack\n' +
      'or a disposable Postgres + pgvector test DB.\n'
    );
    process.exit(2);
  }

  const { getPool, closePool, isDisposableDbHost, effectiveDbTarget } = await import('../lib/db/client.mjs');

  // Ground-truth guard: this fixture must reflect a FRESH MIGRATION REPLAY on a
  // vanilla self-hosted Postgres — what postgres-parity CI's bare
  // pgvector/pgvector container actually verifies against. Regenerating it from
  // a long-lived store has now gone wrong three times: 808beb8 (2026-07-14,
  // reverted same day by 35a737e) and 154fb57 (2026-07-22, which undid that
  // fix) both pulled in Supabase's platform extensions/grants and drifted CI
  // red; then on 2026-08-08 it happened again against the self-hosted store
  // that replaced Supabase, in a subtler way — a restored database renumbers
  // `attnum` past `DROP COLUMN` tombstones, so 9 `ordinal_position` values came
  // out different from what a replay produces.
  //
  // The first two were caught by a denylist of Supabase hostnames. The third
  // walked straight through it, because production had stopped being a Supabase
  // host. The check is now an ALLOWLIST of loopback hosts (`isDisposableDbHost`)
  // and fails closed: any host that is not demonstrably a throwaway is refused,
  // whatever brand of Postgres is behind it.
  //
  // 2026-09-05: this guard is now the ONLY thing that catches the third
  // incident's ordinal half. adopt-mode's comparator re-ranks
  // `ordinal_position` to a dense 1..N on both sides (`denseRankColumnPositions`
  // in `setup-postgres.mjs`), because attnum is column history and a
  // legitimately dump-restored store must be adoptable — so a fixture
  // regenerated from such a store no longer turns any diff red on ordinals
  // alone. The platform-layer half (extensions, grants) is still caught
  // downstream, and this guard still refuses the generation outright. Do not
  // relax it on the strength of the comparator's new tolerance.
  let parsedDbUrl;
  try {
    parsedDbUrl = new URL(process.env.AUDIT_DB_URL);
  } catch {
    process.stderr.write('AUDIT_DB_URL is not a valid URL — expected a postgresql:// connection string.\n');
    process.exit(2);
  }
  // Effective host, not the displayed one: `?host=` overrides the URL authority
  // in the parser `pg` uses, so reading `.hostname` lets a production DSN pass
  // this allowlist wearing a loopback URL (2026-09-04, same fix as client.mjs).
  const effectiveHost = effectiveDbTarget(parsedDbUrl).host;
  if (!isDisposableDbHost(effectiveHost)) {
    process.stderr.write(
      `AUDIT_DB_URL points at host "${effectiveHost}", which is not a recognised disposable ` +
      'database host — refusing to generate the schema fixture from it.\n' +
      'This fixture is the ground truth for "what a fresh migration replay produces", so it must come ' +
      'from a database that IS one. A long-lived store drifts from that in ways that are invisible in ' +
      'the diff: a hosted platform layer adds extensions and grants, and a dump/restore renumbers ' +
      'column ordinals past DROP COLUMN tombstones.\n' +
      'Generate it from a fresh container instead: `npm run db:local:regen` (spins up a local ' +
      'pgvector/pgvector container, migrates it, and writes the fixture from that) — or, if CI already ' +
      'ran, download its uploaded `live-schema` artifact and use it directly (the pattern 35a737e used).\n'
    );
    process.exit(2);
  }

  const pool = await getPool();
  if (!pool) {
    process.stderr.write('getPool() returned null — check AUDIT_DB_URL resolution.\n');
    process.exit(2);
  }

  const out = { schema: 'public' };
  for (const [key, sql] of Object.entries(QUERIES)) {
    process.stderr.write(`  [expected-schema] querying ${key}…\n`);
    const res = await pool.query(sql);
    out[key] = res.rows;
  }

  await closePool();

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  atomicWriteFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
  process.stderr.write(`  [expected-schema] wrote ${outPath}\n`);
}

// Mirrors the `_internals` pattern setup-postgres.mjs already uses for its
// own (hand-duplicated, kept-in-lock-step) copy of QUERIES.tables — lets a
// test exercise the REAL query text directly instead of a third copy.
export const _internals = Object.freeze({ QUERIES });

// Entrypoint guard (matches setup-postgres.mjs's own convention) — without
// this, `_internals` above couldn't be imported from a test at all: `main()`
// was previously called unconditionally on import, so a test importing this
// module for QUERIES would trigger a real DB preflight (or a hard
// process.exit(2) with AUDIT_DB_URL unset) as a side effect of the import.
const invoked = isInvokedAsScript(import.meta.url);
if (invoked) {
  main().catch((err) => {
    process.stderr.write(`ERROR: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}
