// Correcciones de fichaje: el día de las salidas pasada la medianoche, de quién
// es el fichaje, la doble aprobación y lo que se acepta al pedirlas.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.TURSO_DATABASE_URL = 'file:' + join(mkdtempSync(join(tmpdir(), 'solicitudes-')), 'a.db');
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { default: solicitudes, resolverSolicitud } = await import('../api/solicitudes.js');

const db = createClient({ url: process.env.TURSO_DATABASE_URL });
const CM = 'Corte de Manga';
const NOMBRES = ['Carlos', 'Paola', 'Albert'];

before(async () => {
  await crearEmpleados(db, NOMBRES.map((n) => [n, 'h-' + n]));
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '',
    corregido INTEGER NOT NULL DEFAULT 0, motivo TEXT NOT NULL DEFAULT '', device_id TEXT NOT NULL DEFAULT '')`);
});

const limpiar = async () => {
  await db.execute('DELETE FROM fichajes');
  try { await db.execute('DELETE FROM solicitudes'); } catch { /* aún no existe */ }
};
const F = async (emp, tipo, fecha, hora) => Number((await db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
  args: [emp, tipo, fecha, hora, msDeMadrid(fecha, hora), CM],
})).lastInsertRowid);
const fichajesDe = async (emp) => (await db.execute({ sql: 'SELECT id, tipo, fecha, hora, timestamp FROM fichajes WHERE empleado = ? ORDER BY timestamp', args: [emp] }))
  .rows.map((f) => `${f.tipo} ${f.fecha} ${String(f.hora).slice(0, 5)}`);

const pedir = async (empleado, extra) => {
  const res = respuesta();
  await solicitudes(peticion({ method: 'POST', headers: { 'x-sesion-empleado': emitirSesionEmpleado(empleado, 'h-' + empleado) },
    body: { empleado, centro: CM, tipo_solicitud: 'crear', tipo_fichaje: 'salida', motivo: 'se me olvidó', ...extra } }), res);
  return res;
};
const aprobar = async (id) => resolverSolicitud(db, Number(id), 'aprobada', '', 'ADMIN');
const pedirYAprobar = async (empleado, extra) => {
  const res = await pedir(empleado, extra);
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  return aprobar(res.body.id);
};
const estado = async (id) => (await db.execute({ sql: 'SELECT estado FROM solicitudes WHERE id = ?', args: [id] })).rows[0].estado;

// ── Salidas pasada la medianoche ──
test('salida 01:30 pedida con el día de la entrada se guarda al día siguiente', async () => {
  await limpiar();
  await F('Carlos', 'entrada', '2026-12-31', '18:00:00');
  assert.equal((await pedirYAprobar('Carlos', { fecha: '2026-12-31', hora_propuesta: '01:30:00' })).ok, true);
  assert.deepEqual(await fichajesDe('Carlos'), ['entrada 2026-12-31 18:00', 'salida 2027-01-01 01:30']);
  const s = (await db.execute("SELECT timestamp FROM fichajes WHERE tipo = 'salida'")).rows[0];
  assert.equal(Number(s.timestamp), msDeMadrid('2027-01-01', '01:30'));
});

test('salida pedida ya con el día siguiente no se desplaza otra vez, aunque hoy haya otra entrada', async () => {
  await limpiar();
  await F('Carlos', 'entrada', '2026-12-04', '18:00:00');
  await F('Carlos', 'entrada', '2026-12-05', '18:00:00');
  assert.equal((await pedirYAprobar('Carlos', { fecha: '2026-12-05', hora_propuesta: '01:30' })).ok, true);
  assert.deepEqual(await fichajesDe('Carlos'), ['entrada 2026-12-04 18:00', 'salida 2026-12-05 01:30', 'entrada 2026-12-05 18:00']);
});

test('corrección normal del mismo día, sin cambios', async () => {
  await limpiar();
  await F('Carlos', 'entrada', '2026-12-04', '10:00:00');
  await pedirYAprobar('Carlos', { fecha: '2026-12-04', hora_propuesta: '18:00:00' });
  assert.deepEqual(await fichajesDe('Carlos'), ['entrada 2026-12-04 10:00', 'salida 2026-12-04 18:00']);
});

test('modificar una salida de las 00:20 a las 23:50 la devuelve al día anterior', async () => {
  await limpiar();
  await F('Carlos', 'entrada', '2027-01-01', '16:00:00');
  const id = await F('Carlos', 'salida', '2027-01-02', '00:20:00');
  await pedirYAprobar('Carlos', { tipo_solicitud: 'modificar', fichaje_id: id, fecha: '2027-01-02', hora_original: '00:20', hora_propuesta: '23:50:00' });
  assert.deepEqual(await fichajesDe('Carlos'), ['entrada 2027-01-01 16:00', 'salida 2027-01-01 23:50']);
});

test('modificar sin fichaje_id (Telegram) no pisa la salida del turno anterior', async () => {
  await limpiar();
  await F('Carlos', 'entrada', '2026-12-03', '18:00:00');
  await F('Carlos', 'salida', '2026-12-04', '00:20:00');
  await F('Carlos', 'entrada', '2026-12-04', '18:00:00');
  await F('Carlos', 'salida', '2026-12-05', '00:40:00');
  await pedirYAprobar('Carlos', { tipo_solicitud: 'modificar', fecha: '2026-12-04', hora_propuesta: '01:30' });
  assert.deepEqual(await fichajesDe('Carlos'),
    ['entrada 2026-12-03 18:00', 'salida 2026-12-04 00:20', 'entrada 2026-12-04 18:00', 'salida 2026-12-05 01:30']);
});

test('salida sin ningún sitio posible: se rechaza, sigue pendiente y no se guarda nada', async () => {
  await limpiar();
  await F('Carlos', 'entrada', '2026-12-04', '18:00:00');
  const res = await pedir('Carlos', { fecha: '2026-12-04', hora_propuesta: '17:00' }); // sería un turno de 23 h
  const r = await aprobar(res.body.id);
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
  assert.match(r.error, /entrada/);
  assert.equal(await estado(res.body.id), 'pendiente');
  assert.deepEqual(await fichajesDe('Carlos'), ['entrada 2026-12-04 18:00']);
});

// ── De quién es el fichaje ──
test('no se puede pedir quitar ni cambiar el fichaje de otra persona', async () => {
  await limpiar();
  const ajeno = await F('Paola', 'entrada', '2026-12-04', '10:00:00');
  for (const tipo_solicitud of ['eliminar', 'modificar']) {
    const res = await pedir('Carlos', { tipo_solicitud, tipo_fichaje: 'entrada', fichaje_id: ajeno, fecha: '2026-12-04', hora_propuesta: '11:00' });
    assert.equal(res.statusCode, 403, tipo_solicitud);
  }
});

test('una solicitud ya guardada con un fichaje ajeno no se aplica al aprobarla', async () => {
  await limpiar();
  const ajeno = await F('Paola', 'entrada', '2026-12-04', '10:00:00');
  await pedir('Carlos', { fecha: '2026-12-04', hora_propuesta: '11:00' }); // crea la tabla
  for (const tipo of ['eliminar', 'modificar']) {
    const id = Number((await db.execute({
      sql: `INSERT INTO solicitudes (empleado, tipo_solicitud, fichaje_id, tipo_fichaje, fecha, hora_propuesta, motivo, creado_en)
            VALUES ('Carlos', ?, ?, 'entrada', '2026-12-04', '11:00', 'x', 1)`, args: [tipo, ajeno],
    })).lastInsertRowid);
    const r = await aprobar(id);
    assert.equal(r.ok, false, tipo);
    assert.equal(await estado(id), 'pendiente');
  }
  assert.deepEqual(await fichajesDe('Paola'), ['entrada 2026-12-04 10:00']);
});

// ── Doble aprobación ──
test('dos aprobaciones a la vez: una aplica y la otra «Ya estaba resuelta»', async () => {
  await limpiar();
  await F('Carlos', 'entrada', '2026-12-04', '10:00:00');
  const res = await pedir('Carlos', { fecha: '2026-12-04', hora_propuesta: '18:00' });
  const rs = await Promise.all([aprobar(res.body.id), aprobar(res.body.id)]);
  assert.equal(rs.filter((r) => r.ok).length, 1);
  assert.match(rs.find((r) => !r.ok).error, /Ya estaba resuelta/);
  assert.deepEqual(await fichajesDe('Carlos'), ['entrada 2026-12-04 10:00', 'salida 2026-12-04 18:00']);
});

// ── Lo que se acepta al pedir ──
test('fecha, horas, tipo y motivo se validan al pedir', async () => {
  const base = { fecha: '2026-12-04', hora_propuesta: '18:00' };
  const malos = [
    { fecha: '4/12/2026' }, { fecha: '2026-02-31' }, { fecha: '<b>' },
    { hora_propuesta: '1' }, { hora_propuesta: '25:00' }, { hora_propuesta: '<img>' }, { hora_original: '<img src=x>' },
    { tipo_fichaje: 'fiesta' }, { tipo_solicitud: 'otra' },
    { motivo: 'x'.repeat(501) }, { motivo: { a: 1 } }, { fichaje_id: 'abc' },
  ];
  for (const m of malos) assert.equal((await pedir('Carlos', { ...base, ...m })).statusCode, 400, JSON.stringify(m).slice(0, 60));
  assert.equal((await pedir('Carlos', { ...base, motivo: 'x'.repeat(500) })).statusCode, 201);
});

// ── «Mis horas» avisa del día en que se guardará ──
function cargarMisHoras() {
  const el = () => ({ addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } });
  const ctx = vm.createContext({ document: { getElementById: el }, localStorage: { getItem: () => null }, location: {} });
  vm.runInContext(readFileSync(new URL('../mis-horas.js', import.meta.url), 'utf8'), ctx);
  return ctx;
}

test('«Mis horas»: avisa cuando la salida se guardará en otro día', () => {
  const { avisoSalida } = cargarMisHoras();
  const e = { id: 1, tipo: 'entrada', fecha: '2026-12-31', hora: '18:00' };
  assert.equal(avisoSalida([e], '2026-12-31', '01:30'), 'Se guardará como salida del 1/1 a las 01:30.');
  assert.equal(avisoSalida([e], '2027-01-01', '01:30'), 'Se guardará como salida del 1/1 a las 01:30.');
  assert.equal(avisoSalida([e], '2026-12-31', '23:00'), '');
  const s = { id: 2, tipo: 'salida', fecha: '2027-01-01', hora: '00:20' };
  assert.equal(avisoSalida([e, s], '2027-01-01', '23:50', s), 'Se guardará como salida del 31/12 a las 23:50.');
});
