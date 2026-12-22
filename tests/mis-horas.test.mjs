// «Mis horas»: cada persona ve su mes y pide correcciones solo en su nombre.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.TURSO_DATABASE_URL = 'file:' + join(mkdtempSync(join(tmpdir(), 'mis-horas-')), 'a.db');
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { default: solicitudes } = await import('../api/solicitudes.js');

const db = createClient({ url: process.env.TURSO_DATABASE_URL });
const CM = 'Corte de Manga';
const PAOLA = { 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') };
const AHORA = msDeMadrid('2026-12-08', '12:00');

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '',
    corregido INTEGER NOT NULL DEFAULT 0, motivo TEXT NOT NULL DEFAULT '', device_id TEXT NOT NULL DEFAULT '')`);
  const F = (emp, tipo, fecha, hora) => db.execute({
    sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
    args: [emp, tipo, fecha, hora, msDeMadrid(fecha, hora), CM],
  });
  await F('Paola', 'entrada', '2026-12-02', '10:05:00');
  await F('Paola', 'salida', '2026-12-02', '18:00:00');
  await F('Paola', 'entrada', '2026-12-04', '10:00:00');
  await F('Albert', 'entrada', '2026-12-02', '10:00:00');
  const H = (emp, fecha, e, s) => db.execute({
    sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, 'x', 'validado', 1)",
    args: [emp, CM, fecha, e, s],
  });
  await H('Paola', '2026-12-02', '10:00', '18:00');
  await H('Paola', '2026-12-03', '10:00', '18:00'); // tocaba y no fichó
  await H('Paola', '2026-12-10', '10:00', '18:00'); // aún no ha llegado
  await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, ?, 1)', args: ['Paola', CM, 'sala', 28] });
});

const misHoras = async (headers, query = {}) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ query: { modulo: 'mis-horas', mes: '2026-12', ...query }, headers }), res, { ahora: () => AHORA });
  return res;
};

test('cada persona ve su mes: días con horario y fichajes, resumen y sus fichajes', async () => {
  const res = await misHoras(PAOLA);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const b = res.body;
  assert.equal(b.nombre, 'Paola');
  assert.equal(b.hoy, '2026-12-08');
  assert.deepEqual(b.dias.map((d) => d.fecha), ['2026-12-02', '2026-12-03', '2026-12-04'], 'hasta hoy, incluidos los días que tocaba y no hay fichajes');
  const d2 = b.dias[0];
  assert.equal(d2.horario, '10:00–18:00');
  assert.equal(d2.minutos, 480, 'cuenta el horario, no los 475 fichados');
  assert.equal(d2.tramos.length, 1, 'y lo fichado se sigue viendo');
  assert.equal(d2.horario_min, 480);
  assert.equal(b.dias[1].sin_fichar, true);
  assert.equal(b.dias[2].sin_cerrar, true);
  assert.equal(b.resumen.contrato_semanal_h, 28);
  assert.equal(b.dias[1].minutos, 480, 'se le olvidó fichar: cuenta su turno');
  assert.equal(b.resumen.trabajado_h, 16);
  assert.ok(b.fichajes.every((f) => f.id && f.tipo && f.fecha && f.hora), 'para poder pedir la corrección del fichaje concreto');
  assert.ok(!b.fichajes.some((f) => 'device_id' in f), 'sin datos técnicos');
});

test('«Mis horas» solo con sesión de la persona', async () => {
  assert.equal((await misHoras({})).statusCode, 401);
  assert.equal((await misHoras({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') })).statusCode, 403, 'gerencia tiene Horas para nóminas');
  assert.equal((await misHoras(PAOLA, { mes: 'diciembre' })).statusCode, 400);
});

const pedir = async (headers, empleado) => {
  const res = respuesta();
  await solicitudes(peticion({ method: 'POST', headers, body: {
    empleado, centro: CM, tipo_solicitud: 'crear', tipo_fichaje: 'salida', fecha: '2026-12-04', hora_propuesta: '18:00:00', motivo: 'se me olvidó',
  } }), res);
  return res;
};

test('nadie puede pedir una corrección en nombre de otro', async () => {
  assert.equal((await pedir({}, 'Paola')).statusCode, 401, 'sin sesión, nada');
  assert.equal((await pedir(PAOLA, 'Albert')).statusCode, 403);
  assert.equal((await pedir(PAOLA, 'Paola')).statusCode, 201);
  const b = (await misHoras(PAOLA)).body;
  assert.equal(b.solicitudes.length, 1);
  assert.equal(b.solicitudes[0].estado, 'pendiente');
  assert.equal(b.dias.find((d) => d.fecha === '2026-12-04').pendiente, true, 'el día muestra que hay una corrección pedida');
});
