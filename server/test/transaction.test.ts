import { expect, it, vi } from 'vitest';
import pg from 'pg';
import { withTransaction } from '../src/db.js';

it('never reports success after a caught SQL error aborts a transaction', async () => {
  const pool = new pg.Pool({
    connectionString: process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test',
    max: 1
  });
  try {
    await pool.query('CREATE TEMP TABLE transaction_probe (id integer PRIMARY KEY)');
    await expect(withTransaction(pool, async (client) => {
      await client.query('INSERT INTO transaction_probe VALUES (1)');
      await expect(client.query('INSERT INTO transaction_probe VALUES (1)')).rejects.toMatchObject({ code: '23505' });
      return 'saved';
    })).rejects.toThrow('Transaction rolled back instead of committing');
    expect((await pool.query('SELECT id FROM transaction_probe')).rows).toEqual([]);
    await withTransaction(pool, (client) => client.query('INSERT INTO transaction_probe VALUES (2)'));
    expect((await pool.query('SELECT id FROM transaction_probe')).rows).toEqual([{ id: 2 }]);
  } finally {
    await pool.end();
  }
});

it('discards a connection when rollback fails and preserves the original error', async () => {
  const release = vi.fn();
  const query = vi.fn(async (sql: string) => {
    if (sql === 'ROLLBACK') throw new Error('connection lost');
  });
  const pool = { connect: async () => ({ query, release }) } as unknown as pg.Pool;
  const original = new Error('write failed');
  await expect(withTransaction(pool, async () => { throw original; })).rejects.toBe(original);
  expect(query.mock.calls).toEqual([['BEGIN'], ['ROLLBACK']]);
  expect(release).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledWith(true);
});
