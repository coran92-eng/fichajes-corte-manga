// Avisos de puntualidad: llegar tarde (al fichar), no fichar y no cerrar el turno, con umbrales ajustables.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { prepararEsquemaHorarios } from '../api/_horarios-esquema.js';
import { crearEmpleados } from './ayuda.mjs';
import { GERENCIA, prepararAvisos } from '../api/_avisos.js';
import { revisarReloj, msDeMadrid } from '../api/_reloj.js';
import { avisarLlegadaTarde, umbralesAvisos, guardarUmbrales } from '../api/_puntualidad.js';
import { respuesta, peticion } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { emitirSesionResponsable } = await import('../api/_tareas-lib.js');

const db = createClient({ url: ':memory:' });
const CM = 'Corte de Manga';
let pushes;
const deps = {
  enviarPush: async (_db, a, carga) => { pushes.push({ a, ...carga }); return { enviados: 1 }; },
  avisarTelegram: async () => {},
};
const H = (empleado, fecha, e, s) => db.execute({
  sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, '2026-W50', 'validado', 1)",
  args: [empleado, CM, fecha, e, s],
});
const F = (empleado, tipo, ts) => db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)', args: [empleado, tipo, '', '', ts, CM],
});
const aGerencia = () => pushes.filter((p) => p.a.includes(GERENCIA));

before(async () => {
  await prepararEsquemaHorarios(db);
  await prepararAvisos(db);
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2'], ['Carlos', 'h3'], ['Niko', 'h4'], ['Victor', 'h5']]);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
    fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
});
beforeEach(() => { pushes = []; });

test('por defecto: tarde a partir de 5 min, sin entrada a los 15, sin salida a gerencia a la hora', async () => {
  assert.deepEqual(await umbralesAvisos(db), { tarde_min: 5, sin_entrada_min: 15, sin_salida_min: 60, recordatorio_min: 30 });
});

test('llegar tarde avisa a gerencia al momento, una vez, y no si es dentro del margen', async () => {
  await H('Paola', '2026-12-09', '17:00', '23:00');
  assert.equal(await avisarLlegadaTarde(db, { empleado: 'Paola', centro: CM, timestamp: msDeMadrid('2026-12-09', '17:04') }, deps), null);
  assert.equal(aGerencia().length, 0, 'a los 4 min es puntual');
  const r = await avisarLlegadaTarde(db, { empleado: 'Paola', centro: CM, timestamp: msDeMadrid('2026-12-09', '17:12') }, deps);
  assert.equal(r.retraso, 12);
  assert.equal(aGerencia().length, 1);
  assert.match(aGerencia()[0].titulo, /Paola ha llegado 12 min tarde/);
  assert.match(aGerencia()[0].cuerpo, /17:12.*17:00/);
  pushes = [];
  await avisarLlegadaTarde(db, { empleado: 'Paola', centro: CM, timestamp: msDeMadrid('2026-12-09', '17:20') }, deps);
  assert.equal(aGerencia().length, 0, 'no se repite');
});

test('llegar tarde a un turno que empieza de noche y se ficha pasada la medianoche', async () => {
  await H('Victor', '2026-12-09', '23:30', '04:00');
  const r = await avisarLlegadaTarde(db, { empleado: 'Victor', centro: CM, timestamp: msDeMadrid('2026-12-10', '00:05') }, deps);
  assert.equal(r.retraso, 35);
});

test('sin turno ese día, no hay retraso que avisar', async () => {
  assert.equal(await avisarLlegadaTarde(db, { empleado: 'Albert', centro: CM, timestamp: msDeMadrid('2026-12-09', '12:00') }, deps), null);
});

test('los umbrales se cambian y el reloj los usa', async () => {
  await guardarUmbrales(db, { tarde_min: 10, sin_entrada_min: 30, sin_salida_min: 45 });
  assert.deepEqual(await umbralesAvisos(db), { tarde_min: 10, sin_entrada_min: 30, sin_salida_min: 45, recordatorio_min: 30 }, 'lo que no se manda se queda como estaba');
  await H('Niko', '2026-12-10', '10:00', '18:00');
  assert.equal((await revisarReloj(db, msDeMadrid('2026-12-10', '10:20'), deps)).noFichados, 0, 'a los 20 min aún no (umbral 30)');
  assert.equal((await revisarReloj(db, msDeMadrid('2026-12-10', '10:31'), deps)).noFichados, 1);
  await H('Carlos', '2026-12-10', '09:00', '17:00');
  await F('Carlos', 'entrada', msDeMadrid('2026-12-10', '09:00'));
  assert.equal((await revisarReloj(db, msDeMadrid('2026-12-10', '17:40'), deps)).sinSalidaGerencia, 0);
  assert.equal((await revisarReloj(db, msDeMadrid('2026-12-10', '17:46'), deps)).sinSalidaGerencia, 1, 'a los 45 min, a gerencia');
  // Con 10 min de margen, 8 min tarde no avisa.
  await H('Albert', '2026-12-10', '12:00', '20:00');
  assert.equal(await avisarLlegadaTarde(db, { empleado: 'Albert', centro: CM, timestamp: msDeMadrid('2026-12-10', '12:08') }, deps), null);
  await guardarUmbrales(db, { tarde_min: 5, sin_entrada_min: 15, sin_salida_min: 60 });
});

test('los umbrales fuera de rango se rechazan', async () => {
  await assert.rejects(() => guardarUmbrales(db, { tarde_min: 0, sin_entrada_min: 15, sin_salida_min: 60 }));
  await assert.rejects(() => guardarUmbrales(db, { tarde_min: 5, sin_entrada_min: 15, sin_salida_min: 9999 }));
});

test('ajustes de avisos: los ve el encargado, los cambia solo gerencia', async () => {
  const llamar = async (headers, method = 'GET', body = {}) => {
    const res = respuesta();
    await atenderModulo(db, peticion({ method, query: { modulo: 'ajustes-avisos' }, headers, body }), res, deps);
    return res;
  };
  const enc = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
  const adm = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
  assert.equal((await llamar({})).statusCode, 403);
  assert.deepEqual((await llamar(enc)).body, { tarde_min: 5, sin_entrada_min: 15, sin_salida_min: 60, recordatorio_min: 30 });
  assert.equal((await llamar(enc, 'PUT', { tarde_min: 7, sin_entrada_min: 15, sin_salida_min: 60 })).statusCode, 403);
  assert.equal((await llamar(adm, 'PUT', { tarde_min: 7, sin_entrada_min: 15, sin_salida_min: 60 })).statusCode, 200);
  assert.equal((await umbralesAvisos(db)).tarde_min, 7);
  const mal = await llamar(adm, 'PUT', { tarde_min: 7, sin_entrada_min: 1, sin_salida_min: 60 });
  assert.equal(mal.statusCode, 400);
  assert.match(mal.body.error, /sin_entrada_min/);
});

test('recordatorio antes del turno: a la persona, una vez, solo con el horario publicado y si aún no ha fichado', async () => {
  await H('Paola', '2026-12-12', '17:00', '23:00');
  await db.execute({
    sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en, rol_primera) VALUES ('Albert', ?, '2026-12-12', '17:00', '23:00', '2026-W50', 'pendiente', 1, 'sala')",
    args: [CM],
  });
  await H('Carlos', '2026-12-12', '17:00', '23:00');
  await F('Carlos', 'entrada', msDeMadrid('2026-12-12', '16:30'));
  const pronto = await revisarReloj(db, msDeMadrid('2026-12-12', '16:20'), deps);
  assert.equal(pronto.recordatorios, 0, 'a los 40 min aún no');
  const r = await revisarReloj(db, msDeMadrid('2026-12-12', '16:35'), deps);
  assert.equal(r.recordatorios, 1);
  const p = pushes.find((x) => x.a[0] === 'Paola');
  assert.match(p.titulo, /Hoy entras a las 17:00/);
  assert.ok(!pushes.some((x) => x.a[0] === 'Albert'), 'sin publicar, no');
  assert.ok(!pushes.some((x) => x.a[0] === 'Carlos'), 'ya ha fichado');
  pushes = [];
  assert.equal((await revisarReloj(db, msDeMadrid('2026-12-12', '16:45'), deps)).recordatorios, 0, 'no se repite');
  // Con 0 minutos, desactivado.
  await guardarUmbrales(db, { recordatorio_min: 0 });
  await H('Niko', '2026-12-12', '19:00', '23:00');
  assert.equal((await revisarReloj(db, msDeMadrid('2026-12-12', '18:40'), deps)).recordatorios, 0);
  await guardarUmbrales(db, { recordatorio_min: 30 });
});
