// «Horas del mes» lee ahora el cierre del mes: el encargado recibe solo lo que ya veía.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, respuesta, peticion } from './ayuda.mjs';
process.env.QR_SECRET = 'q'; process.env.AUTH_SECRET = 'a'; process.env.ADMIN_PASSWORD = 'adm'; process.env.ENCARGADO_PASSWORD = 'enc';
const { initSchema, emitirSesionResponsable } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const CM = 'Corte de Manga';
let db;
before(async () => {
  db = baseDePrueba();
  await initSchema(db);
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Ana', 'h1']]);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT, fecha TEXT, hora TEXT,
    timestamp INTEGER, centro TEXT DEFAULT '', corregido INTEGER DEFAULT 0, sin_conexion INTEGER DEFAULT 0, por_aprobar INTEGER NOT NULL DEFAULT 0)`);
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Ana', ?, 'sala', 40)", args: [CM] });
  for (const [tipo, h] of [['entrada', '10:00:00'], ['salida', '18:00:00']]) await db.execute({
    sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?,?,?,?,?,?)',
    args: ['Ana', tipo, '2026-12-14', h, Date.parse(`2026-12-14T${h}+01:00`), CM] });
});
const pedir = async (nivel, clave, extra = {}) => {
  const res = respuesta();
  const headers = nivel ? { 'x-auth-token': emitirSesionResponsable(nivel, clave) } : {};
  await atenderModulo(db, peticion({ query: { modulo: 'nominas', mes: '2026-12', centro: CM, ...extra }, headers }), res, { ahora: () => Date.parse('2026-12-22T12:00:00+01:00') });
  return res;
};
test('gerencia lo ve todo; el encargado, solo lo previsto y lo trabajado', async () => {
  const g = await pedir('ADMIN', 'adm');
  assert.equal(g.statusCode, 200);
  assert.ok(Object.keys(g.body.filas[0]).some((k) => /contrato/.test(k)), Object.keys(g.body.filas[0]).join());
  const e = await pedir('ENCARGADO', 'enc');
  assert.equal(e.statusCode, 200);
  assert.equal(e.body.filas[0].trabajado_h, 8);
  const permitido = new Set(['nombre', 'rol', 'horario_h', 'trabajado_h', 'fichado_h', 'turnos_abiertos', 'por_aprobar_h', 'visitante', 'local_origen']);
  for (const f of e.body.filas) for (const k of Object.keys(f)) assert.ok(permitido.has(k), k);
  assert.deepEqual(Object.keys(e.body).sort(), ['centro', 'cerrado', 'desde', 'filas', 'hasta', 'mes', 'por_horario']);
});
test('el CSV de la gestoría, solo gerencia; sin sesión, nada', async () => {
  assert.equal((await pedir('ENCARGADO', 'enc', { formato: 'csv' })).statusCode, 403);
  assert.equal((await pedir('', '')).statusCode, 403);
});
