// Registros (admin): filtros, carga por páginas y la paginación de GET /api/fichajes.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';
import { filtrar, cargarPaginas, rangoPorDefecto } from '../registros.js';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'reg-')), 'r.db');
Object.assign(process.env, { TURSO_DATABASE_URL: URL_BD, TURSO_AUTH_TOKEN: 'x', AUTH_SECRET: 'auth-de-prueba', ADMIN_PASSWORD: 'adm' });
const L = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;
const db = createClient({ url: URL_BD });
const llamar = async (query = {}) => {
  const res = respuesta();
  await fichajes(peticion({ query, headers: { 'x-auth-token': L.emitirSesionResponsable('ADMIN', 'adm') } }), res);
  return res.body;
};
const T0 = new Date('2026-12-01T10:00:00').getTime();

before(async () => {
  await crearEmpleados(db, [['Carlos', 'h'], ['Paola', 'h']]);
  await L.initSchema(db);
  await llamar(); // crea la tabla de fichajes
  // 25 fichajes; cada instante lo comparten dos personas, para que el corte de página caiga entre empates.
  for (let i = 0; i < 25; i++) {
    await db.execute({
      sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
      args: [i % 2 ? 'Paola' : 'Carlos', 'entrada', '2026-12-01', '10:00', T0 + Math.floor(i / 2), 'Corte de Manga'],
    });
  }
});

test('página a página salen todos, una sola vez y de más nuevo a más viejo', async () => {
  const pedidas = [];
  const { filas, cortado } = await cargarPaginas((p) => { pedidas.push(p); return llamar(p); }, { tam: 4 });
  assert.equal(cortado, false);
  assert.equal(filas.length, 25);
  assert.equal(new Set(filas.map((f) => f.id)).size, 25);
  assert.equal(pedidas.length, 7);
  assert.deepEqual(filas.map((f) => Number(f.timestamp)), [...filas].map((f) => Number(f.timestamp)).sort((a, b) => b - a));
});

test('los parámetros de siempre siguen igual', async () => {
  assert.equal((await llamar({ limit: '1' })).length, 1);
  assert.equal((await llamar({ empleado: 'Paola' })).length, 12);
  assert.equal((await llamar({ desde: String(T0 + 12) })).length, 1);
});

test('si se llega al tope y quedan más, se dice', async () => {
  const r = await cargarPaginas(llamar, { tam: 10, tope: 10 });
  assert.deepEqual([r.filas.length, r.cortado], [10, true]);
});

test('el rango se pide con un día de margen y si el servidor repitiera no hay bucle', async () => {
  let n = 0, primera;
  const r = await cargarPaginas(async (p) => { primera ||= p; n++; return [{ id: 1, timestamp: 1 }]; },
    { desde: '2026-12-01', hasta: '2026-12-02', tam: 1 });
  assert.equal(n, 2);
  assert.equal(r.filas.length, 1);
  assert.equal(primera.desde, new Date(2026, 10, 30).getTime());
  assert.equal(primera.hasta, new Date(2026, 11, 4).getTime());
});

test('filtros: centro, nombre y fechas; por defecto, los últimos 60 días', () => {
  const filas = [
    { empleado: 'Carlos', centro: 'Corte de Manga', fecha: '2026-12-01' },
    { empleado: 'Carla', centro: 'La Sastreria BCN', fecha: '2026-12-02' },
    { empleado: 'Paola', centro: 'Corte de Manga', fecha: '2026-11-01' },
  ];
  assert.deepEqual(filtrar(filas, { centro: 'Corte de Manga', desde: '2026-12-01' }).map((f) => f.empleado), ['Carlos']);
  assert.deepEqual(filtrar(filas, { empleado: ' car ', hasta: '2026-12-01' }).map((f) => f.empleado), ['Carlos']);
  assert.deepEqual(rangoPorDefecto(new Date(2026, 11, 22)), { desde: '2026-10-24', hasta: '' });
});
