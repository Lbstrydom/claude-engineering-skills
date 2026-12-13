/**
 * @fileoverview `check-rls`'s exposure query against real catalog ACLs: a grant to PUBLIC must count.
 * Everything happens inside one transaction that is rolled back (Postgres roles are transactional), so the shared test
 * database is left as it was.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { assertDisposableDbUrl } from '../scripts/lib/db/client.mjs';
import { findExposedGrants } from '../scripts/check-rls.mjs';

const DSN = process.env.AUDIT_DB_TEST_URL;

describe('findExposedGrants (live catalog)', { skip: !DSN && 'AUDIT_DB_TEST_URL unset' }, () => {
  let client;
  const tables = ['rls_probe_public', 'rls_probe_role', 'rls_probe_column', 'rls_probe_member', 'rls_probe_setrole', 'rls_probe_private'];

  before(async () => {
    assertDisposableDbUrl(DSN);
    client = new pg.Client({ connectionString: DSN });
    await client.connect();
    await client.query('BEGIN');
    for (const role of ['anon', 'authenticated']) {
      const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (!rowCount) await client.query(`CREATE ROLE ${role}`);
    }
    for (const t of tables) await client.query(`CREATE TABLE public.${t} (id int, secret text)`);
    await client.query('CREATE ROLE rls_probe_group');
    await client.query('GRANT rls_probe_group TO anon');
    await client.query('GRANT SELECT ON public.rls_probe_public TO PUBLIC');
    await client.query('GRANT INSERT ON public.rls_probe_role TO authenticated');
    await client.query('GRANT SELECT (secret) ON public.rls_probe_column TO anon');
    await client.query('GRANT DELETE ON public.rls_probe_member TO rls_probe_group');
    // Reachable only by SET ROLE: the membership passes no privileges on by inheritance.
    await client.query('CREATE ROLE rls_probe_setonly');
    await client.query('GRANT rls_probe_setonly TO authenticated WITH INHERIT FALSE, SET TRUE');
    await client.query('GRANT UPDATE ON public.rls_probe_setrole TO rls_probe_setonly');
  });

  after(async () => {
    if (!client) return;
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  });

  const hits = async (table) => (await findExposedGrants(client, [table])).map((r) => `${r.grantee}:${r.privilege_type}`);

  it('a PUBLIC grant is exposure, for the table and through it for anon and authenticated', async () => {
    assert.deepEqual(await hits('rls_probe_public'), ['PUBLIC:SELECT', 'anon:SELECT', 'authenticated:SELECT']);
  });

  it('a direct, a column-level and an inherited grant each count', async () => {
    assert.deepEqual(await hits('rls_probe_role'), ['authenticated:INSERT']);
    assert.deepEqual(await hits('rls_probe_column'), ['anon:SELECT']);
    assert.deepEqual(await hits('rls_probe_member'), ['anon:DELETE']);
    assert.deepEqual(await hits('rls_probe_setrole'), ['authenticated:UPDATE']);
  });

  it('control: a table nobody was granted reports nothing', async () => {
    assert.deepEqual(await hits('rls_probe_private'), []);
  });
});
