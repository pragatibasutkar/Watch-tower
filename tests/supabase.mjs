// npm install --no-save --package-lock=false @electric-sql/pglite@0.3.14
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const db = new PGlite();
const owner = "11111111-1111-1111-1111-111111111111";
const other = "22222222-2222-2222-2222-222222222222";
await db.exec(`
  create role anon;
  create role authenticated;
  create schema auth;
  create table auth.users(id uuid primary key);
  insert into auth.users values ('${owner}'),('${other}');
  create function auth.uid() returns uuid language sql stable
    as $$ select current_setting('test.uid',true)::uuid $$;
  grant usage on schema auth to authenticated;
`);
await db.exec(readFileSync("supabase.sql", "utf8"));
await db.exec(`insert into public.wt_owner(user_id) values ('${owner}');
set role anon;`);
await assert.rejects(
  db.query("select * from wt_workspaces"),
  /permission denied/,
);
await db.exec(`reset role;set role authenticated;set test.uid='${owner}';`);
await db.query("insert into wt_workspaces values ($1,'private',1)", [owner]);
await db.query(
  "update wt_notice set message='owner notice' where singleton=true returning message",
);
await db.exec(`set test.uid='${other}';`);
assert.deepEqual((await db.query("select * from wt_owner")).rows, []);
assert.deepEqual((await db.query("select * from wt_workspaces")).rows, []);
assert.equal(
  (await db.query("update wt_notice set message='wrong' returning message"))
    .rows.length,
  0,
);
await assert.rejects(
  db.query("update wt_owner set user_id=$1", [other]),
  /permission denied/,
);
await assert.rejects(
  db.query("insert into wt_owner(user_id) values ($1)", [other]),
  /permission denied/,
);
await assert.rejects(
  db.query("insert into wt_workspaces values ($1,'overwrite',1)", [owner]),
  /row-level security/,
);
await db.query("insert into wt_workspaces values ($1,'second',1)", [other]);
await db.exec(`set test.uid='${owner}';`);
const write =
  "update wt_workspaces set payload='saved', revision=2 where revision=1 returning revision";
assert.equal((await db.query(write)).rows.length, 1);
assert.equal((await db.query(write)).rows.length, 0);
assert.deepEqual((await db.query("select payload from wt_workspaces")).rows, [
  { payload: "saved" },
]);
assert.deepEqual((await db.query("select message from wt_notice")).rows, [
  { message: "owner notice" },
]);
await db.close();
console.log(
  "PostgreSQL workspace isolation, revision checks and owner-only controls passed",
);
