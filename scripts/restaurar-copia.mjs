/**
 * Carga una copia de seguridad (copia-fichajes-AAAA-MM-DD.json) en una base de datos VACÍA.
 *
 *   TURSO_DATABASE_URL=libsql://… TURSO_AUTH_TOKEN=… node scripts/restaurar-copia.mjs copia.json
 *
 * Si la base tiene una sola fila, no toca nada. Se ejecuta a mano: la app no puede restaurar.
 */
import { readFileSync } from 'node:fs';
import { createClient } from '@libsql/client';
import { fetchDeNode } from '../api/_db.js';

const comillas = (n) => `"${String(n).replace(/"/g, '""')}"`;

async function restaurar(db, copia) {
  if (copia?.app !== 'fichajes-corte-manga' || copia.version !== 1) throw new Error('Ese archivo no es una copia de esta app.');
  const hay = (await db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")).rows.map((t) => t.name)
    .filter((n) => !/^(sqlite_|libsql_|_)/.test(n));
  for (const nombre of hay) {
    if ((await db.execute(`SELECT 1 FROM ${comillas(nombre)} LIMIT 1`)).rows.length) {
      throw new Error(`La base ya tiene datos (tabla «${nombre}»). Solo se restaura en una base vacía.`);
    }
  }
  let total = 0;
  for (const t of copia.tablas) {
    if (!hay.includes(t.nombre)) await db.execute(t.sql);
    const sql = `INSERT INTO ${comillas(t.nombre)} (${t.columnas.map(comillas).join(', ')}) VALUES (${t.columnas.map(() => '?').join(', ')})`;
    for (let i = 0; i < t.filas.length; i += 100) {
      await db.batch(t.filas.slice(i, i + 100).map((args) => ({ sql, args })), 'write');
    }
    for (const indice of t.indices) await db.execute(indice.replace(/^CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?/i, 'CREATE $1INDEX IF NOT EXISTS '));
    total += t.filas.length;
  }
  // Para que los números nuevos sigan donde iban: la auditoría cita los de antes.
  for (const [nombre, seq] of copia.secuencias || []) {
    await db.batch([
      { sql: 'DELETE FROM sqlite_sequence WHERE name = ?', args: [nombre] },
      { sql: 'INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', args: [nombre, seq] },
    ], 'write');
  }
  return { tablas: copia.tablas.length, filas: total };
}

async function principal() {
  const [archivo] = process.argv.slice(2);
  const url = process.env.TURSO_DATABASE_URL;
  if (!archivo || !url) throw new Error('Uso: TURSO_DATABASE_URL=… TURSO_AUTH_TOKEN=… node scripts/restaurar-copia.mjs copia.json');
  const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN, fetch: fetchDeNode });
  const r = await restaurar(db, JSON.parse(readFileSync(archivo, 'utf8')));
  console.log(`Restaurado: ${r.filas} filas en ${r.tablas} tablas.`);
  console.log('Faltan los secretos, que no van en la copia: genera de nuevo los PIN, vuelve a marcar el iPad del bar y activa los avisos en cada móvil.');
}

principal().catch((e) => { console.error(e.message); process.exitCode = 1; });
