import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';

test('las pruebas rechazan lo mismo que la base de producción', async () => {
  const db = createClient({ url: 'file::memory:' });
  await assert.rejects(db.execute({ sql: 'SELECT 1' }), /undefined or null/);
  await assert.rejects(db.batch([{ sql: 'SELECT 1' }]), /undefined or null/);
  assert.equal((await db.execute('SELECT 1 AS n')).rows[0].n, 1);
  assert.equal((await db.execute({ sql: 'SELECT ? AS n', args: [2] })).rows[0].n, 2);
});
