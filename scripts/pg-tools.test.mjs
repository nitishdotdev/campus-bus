import assert from 'node:assert/strict';
import test from 'node:test';
import { assertCampusArchive, databaseTarget } from './pg-tools.mjs';

test('remote backup uses verified TLS and keeps the password out of arguments and labels', () => {
  const target = databaseTarget('postgresql://owner:example%23only@db.example/campus?sslmode=disable', false);
  assert.equal(target.env.PGPASSWORD, 'example#only');
  assert.equal(target.label, 'db.example/campus');
  assert.equal(new URL(target.url).password, '');
  assert.equal(new URL(target.url).searchParams.get('sslmode'), 'verify-full');
  assert.throws(() => databaseTarget('postgresql://db.example/db?password=test', true));
  assert.throws(() => databaseTarget('postgresql://db-pooler.example/db', true));
  assert.throws(() => databaseTarget('postgresql://localhost/db?host=db.example', false));
});

test('a generic or incomplete PostgreSQL dump cannot pass the restore check', () => {
  const data = ['schema_migrations', 'users', 'buses', 'trips', 'colleges'].map(
    table => '12; 0 1098 TABLE DATA public ' + table + ' owner'
  );
  assert.throws(() => assertCampusArchive('12; 1259 1098 TABLE public users owner'));
  assert.throws(() => assertCampusArchive(data.slice(1).join('\n')));
  assertCampusArchive(data.join('\n'));
});
