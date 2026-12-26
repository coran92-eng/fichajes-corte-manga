// A quien no ha elegido sus vacaciones se le avisa los lunes, y queda apuntado (Coran, 26 dic 2026).
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { avisarSinElegir, sinElegirVacaciones, anioPorElegir, tocaAvisar } = await import('../api/_vacaciones-avisos.js');
const { prepararPedidas } = await import('../api/_vacaciones-equipo.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const LUNES = msDeMadrid('2026-12-28', '12:10');
const push = [];
const deps = { enviarPush: async (_db, a, c) => { push.push({ a: a[0], ...c }); return { enviados: a[0] === 'Bruno' ? 0 : 1 }; }, avisarTelegram: async () => {} };
const A = (e, d, h, t = 'vacaciones') => db.execute({ sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES (?, ?, ?, ?)', args: [e, d, h, t] });

before(async () => {
  await crearEmpleados(db, ['Ana', 'Bruno', 'Carla', 'Dana', 'Eva', 'Fito'].map((n, i) => [n, `h${i}`]));
  await db.execute("UPDATE empleados SET centro = 'La Sastreria BCN' WHERE nombre = 'Fito'");
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await prepararPedidas(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-18', 1, 2, 'abierta')", args: [CM] });
  for (const [n, h] of [['Ana', 40], ['Bruno', 40], ['Carla', 40], ['Dana', 0], ['Eva', 30], ['Fito', 40]]) {
    await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES (?, ?, ?, ?)', args: [n, n === 'Fito' ? 'La Sastreria BCN' : CM, 'sala', h] });
  }
});
beforeEach(async () => {
  push.length = 0;
  for (const t of ['horario_ausencias', 'horario_vacaciones_pedidas', 'avisos_hechos', 'evento_auditoria', "horario_config WHERE clave = 'vacaciones_avisado'"]) {
    try { await db.execute(`DELETE FROM ${t}`); } catch { /* aún no existe */ }
  }
  await A('Ana', '2027-05-03', '2027-06-01');          // 30 días: no le falta nada
  await A('Eva', '2026-12-01', '', 'baja');            // de baja: no se le mete prisa
});

test('qué año y qué lunes', () => {
  assert.equal(anioPorElegir('2026-12-28'), 2027);
  assert.equal(anioPorElegir('2026-10-05'), null, 'de 2026 no se dice nada: no está todo apuntado');
  assert.equal(anioPorElegir('2027-10-04'), 2027);
  assert.equal(anioPorElegir('2027-11-01'), 2028);
  assert.deepEqual(['2026-12-28', '2026-12-29', '2027-01-04', '2027-01-11', '2027-11-08'].map(tocaAvisar), [true, false, true, false, true]);
});

test('se avisa solo a quien le faltan días, una vez, y queda apuntado si le llegó', async () => {
  assert.equal((await avisarSinElegir(db, LUNES, deps)).avisados, 2);
  assert.deepEqual(push.map((p) => p.a), ['Bruno', 'Carla']);
  assert.equal(push[0].titulo, 'Te quedan 30 días de vacaciones de 2027 por elegir');
  assert.equal((await avisarSinElegir(db, LUNES + 300_000, deps)).avisados, 0);
  assert.equal(push.length, 2);
  const s = await sinElegirVacaciones(db, CM, LUNES);
  assert.deepEqual(s, { anio: 2027, personas: [
    { nombre: 'Bruno', quedan: 30, veces: 1, ultimo: '2026-12-28', llego: false },
    { nombre: 'Carla', quedan: 30, veces: 1, ultimo: '2026-12-28', llego: true }] });
});

test('ni otro día ni a deshora; el lunes siguiente se repite y suma', async () => {
  assert.equal((await avisarSinElegir(db, msDeMadrid('2026-12-27', '13:00'), deps)).avisados, 0);
  assert.equal((await avisarSinElegir(db, msDeMadrid('2026-12-28', '09:00'), deps)).avisados, 0);
  await avisarSinElegir(db, LUNES, deps);
  await avisarSinElegir(db, msDeMadrid('2027-01-04', '19:30'), deps);
  assert.equal((await sinElegirVacaciones(db, CM, LUNES)).personas.find((p) => p.nombre === 'Carla').veces, 2);
});

test('lo pedido que espera respuesta cuenta como elegido', async () => {
  await db.execute({ sql: "INSERT INTO horario_vacaciones_pedidas (centro, empleado, accion, desde, hasta, creado_en) VALUES (?, 'Bruno', 'coger', '2027-03-01', '2027-03-28', 1)", args: [CM] });
  assert.equal((await sinElegirVacaciones(db, CM, LUNES)).personas.find((p) => p.nombre === 'Bruno').quedan, 2);
});

test('el reloj lo lanza, gerencia ve quién falta y el encargado no; cada uno ve su bolsa', async () => {
  const llamar = async (headers, query, method = 'GET') => {
    const res = respuesta();
    await atenderModulo(db, peticion({ method, query, headers }), res, { ...deps, ahora: () => LUNES, fetch: async () => ({ ok: true, status: 204 }) });
    return res;
  };
  const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
  assert.equal((await llamar(ADMIN, { modulo: 'reloj' }, 'POST')).statusCode, 200);
  assert.deepEqual(push.filter((p) => /vacaciones/.test(p.titulo)).map((p) => p.a), ['Bruno', 'Carla']);
  const q = { modulo: 'vacaciones', centro: CM, anio: '2027' };
  assert.equal((await llamar(ADMIN, q)).body.sin_elegir.personas.length, 2);
  assert.equal((await llamar({ 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') }, q)).body.sin_elegir, undefined);
  await db.execute("INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, creado_en) VALUES ('Carla', '2026-12-08', 20, 'ajuste', 1)");
  await A('Carla', '2027-03-02', '2027-03-02', 'compensacion');
  const v = (await llamar({ 'x-sesion-empleado': emitirSesionEmpleado('Carla', 'h2') }, { modulo: 'mis-vacaciones' })).body;
  assert.deepEqual(v.bolsa, { horas: 12, dias: 1 });
});
