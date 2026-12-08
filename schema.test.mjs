// Runs the schema migration on in-process Postgres (PGlite) with stand-ins for Supabase's
// anon/authenticated roles and auth.jwt(), then checks who can read and write.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  grant usage on schema auth to anon, authenticated;
`);
await db.exec(readFileSync(new URL('./supabase/migrations/20261030000000_init.sql', import.meta.url), 'utf8'));
await db.exec(`
  grant usage on schema public to anon, authenticated;
  grant all on all tables in schema public to anon, authenticated; -- Supabase's default grants
  insert into managers values ('boss@house.test');
`);

// Run sql as a Supabase role; email = signed-in user's email
async function as(role, email, sql) {
  await db.exec(`reset role; select set_config('request.jwt.claims', '${JSON.stringify(email ? { email } : {})}', false); set role ${role};`);
  try { return (await db.query(sql)).rows; } finally { await db.exec('reset role'); }
}
const denied = p => assert.rejects(p, /row-level security/);

// manager (email case shouldn't matter) can write everything
await as('authenticated', 'Boss@House.test', `insert into members (id, name, rent_share) values ('00000000-0000-0000-0000-000000000001', 'Rafi', 5000)`);
const upsertMeal = n => `insert into meals (member_id, date, count) values ('00000000-0000-0000-0000-000000000001', '2026-10-29', ${n})
  on conflict (member_id, date) do update set count = excluded.count`;
await as('authenticated', 'boss@house.test', upsertMeal(2));
await as('authenticated', 'boss@house.test', upsertMeal(3));
await as('authenticated', 'boss@house.test', `insert into expenses (paid_by, category, amount) values (null, 'food', 1200)`);
await as('authenticated', 'boss@house.test', `insert into deposits (member_id, amount) values ('00000000-0000-0000-0000-000000000001', 3000)`);

// public (no sign-in) can read house data but not write it, and can't see managers
assert.equal((await as('anon', null, 'select count from meals'))[0].count, '3');
assert.equal((await as('anon', null, 'select * from expenses')).length, 1);
assert.equal((await as('anon', null, 'select * from managers')).length, 0);
await denied(as('anon', null, `insert into members (name) values ('Intruder')`));
await as('anon', null, `delete from expenses`); // RLS hides rows: nothing deleted
assert.equal((await as('anon', null, 'select * from expenses')).length, 1);

// a signed-in user who isn't a manager can't write either
await denied(as('authenticated', 'someone@else.test', `insert into deposits (member_id, amount) values ('00000000-0000-0000-0000-000000000001', 1)`));
await as('authenticated', 'someone@else.test', `update members set rent_share = 0`);
assert.equal((await as('anon', null, 'select rent_share from members'))[0].rent_share, '5000');
assert.equal((await as('authenticated', 'someone@else.test', 'select * from managers')).length, 0);

// manager can see only their own managers row
assert.deepEqual(await as('authenticated', 'boss@house.test', 'select email from managers'), [{ email: 'boss@house.test' }]);

// data checks
await assert.rejects(as('authenticated', 'boss@house.test', `insert into expenses (category, amount) values ('food', -5)`), /check/);
await assert.rejects(as('authenticated', 'boss@house.test', `insert into expenses (category, amount) values ('beer', 5)`), /check/);
console.log('ok');
