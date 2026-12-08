// Quién puede leer qué (fase 0 de gerencia): nada de datos personales sin sesión,
// y el registro de jornada no se borra entero nunca.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'acceso-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const { emitirSesionEmpleado, emitirSesionResponsable, initSchema } = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;
const horarios = (await import('../api/horarios.js')).default;
const solicitudes = (await import('../api/solicitudes.js')).default;
const empleados = (await import('../api/empleados.js')).default;

const CM = 'Corte de Manga';
const OTRO = 'La Sastreria BCN';
const db = createClient({ url: URL_BD });
const AHORA = Date.now();
const gerencia = () => ({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') });
const encargado = () => ({ 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') });
const paola = () => ({ 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') });
const llamar = async (h, req) => { const res = respuesta(); await h(req, res); return res; };

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2']]);
  await initSchema(db);
  await db.execute({ sql: "INSERT INTO empleados (nombre, centro, pin_hash) VALUES ('Mare', ?, 'h3')", args: [OTRO] });
  // Las APIs crean sus tablas al primer uso.
  for (const h of [fichajes, solicitudes, empleados]) await llamar(h, peticion({ headers: gerencia() }));
  const fila = (emp, ts, centro = CM) => db.execute({
    sql: `INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, device_id, motivo)
          VALUES (?, 'entrada', '2026-12-08', '10:00:00', ?, ?, 'dev_secreto', 'motivo privado')`,
    args: [emp, ts, centro],
  });
  await fila('Paola', AHORA - 3600_000);
  await fila('Albert', AHORA - 1800_000);
  await fila('Mare', AHORA - 1800_000, OTRO);
  await fila('Paola', AHORA - 60_000);                 // recién fichado: se puede deshacer
  await fila('Albert', AHORA - 40 * 86400_000);        // antiguo
  for (const emp of ['Paola', 'Albert']) {
    await db.execute({
      sql: `INSERT INTO solicitudes (empleado, centro, tipo_solicitud, tipo_fichaje, fecha, motivo, creado_en)
            VALUES (?, ?, 'corregir', 'salida', '2026-12-07', 'motivo de ' || ?, ?)`,
      args: [emp, CM, emp, AHORA],
    });
  }
  await db.execute({ sql: `INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en)
    VALUES ('Albert', ?, '2026-12-08', '10:00', '18:00', '2026-W50', 'validado', 1)`, args: [CM] });
  await db.execute({ sql: `INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en)
    VALUES ('Mare', ?, '2026-12-08', '10:00', '18:00', '2026-W50', 'validado', 1)`, args: [OTRO] });
});

// ── fichajes ─────────────────────────────────────────────────────────────────
test('fichajes: sin sesión no se ve nada', async () => {
  const res = await llamar(fichajes, peticion({ query: { limit: '1' } }));
  assert.equal(res.statusCode, 401);
});

test('fichajes: gerencia lo ve todo, con todos los campos', async () => {
  const res = await llamar(fichajes, peticion({ headers: gerencia() }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 5);
  assert.equal(res.body[0].device_id, 'dev_secreto');
});

test('fichajes: un empleado ve su historial, no el de otro', async () => {
  const suyo = await llamar(fichajes, peticion({ query: { empleado: 'Paola' }, headers: paola() }));
  assert.equal(suyo.statusCode, 200);
  assert.ok(suyo.body.length >= 2 && suyo.body.every((f) => f.empleado === 'Paola'));
  const ajeno = await llamar(fichajes, peticion({ query: { empleado: 'Albert' }, headers: paola() }));
  assert.equal(ajeno.statusCode, 403);
});

test('fichajes: el equipo de hoy de su centro, sin datos sensibles de los demás', async () => {
  const res = await llamar(fichajes, peticion({
    query: { centro: CM, desde: String(AHORA - 86400_000), hasta: String(AHORA + 60_000) }, headers: paola(),
  }));
  assert.equal(res.statusCode, 200);
  const albert = res.body.find((f) => f.empleado === 'Albert');
  assert.ok(albert, 'sale el compañero');
  assert.equal(albert.device_id, undefined);
  assert.equal(albert.motivo, undefined);
  assert.ok(!res.body.some((f) => f.empleado === 'Mare'), 'nada de otro centro');
});

test('fichajes: ni otro centro ni más de 3 días hacia atrás', async () => {
  const otro = await llamar(fichajes, peticion({ query: { centro: OTRO, desde: String(AHORA - 86400_000) }, headers: paola() }));
  assert.equal(otro.statusCode, 403);
  const largo = await llamar(fichajes, peticion({ query: { centro: CM, desde: String(AHORA - 30 * 86400_000) }, headers: paola() }));
  assert.equal(largo.statusCode, 403);
});

test('fichajes: el iPad de confianza ve el equipo de hoy de su centro', async () => {
  await db.execute({ sql: 'INSERT OR IGNORE INTO centros_cfg (centro) VALUES (?)', args: [CM] });
  await db.execute({ sql: "UPDATE centros_cfg SET dispositivos_confianza = 'dev_ipad' WHERE centro = ?", args: [CM] });
  const ipad = await llamar(fichajes, peticion({
    query: { centro: CM, desde: String(AHORA - 86400_000), hasta: String(AHORA + 60_000) }, headers: { 'x-device-id': 'dev_ipad' },
  }));
  assert.equal(ipad.statusCode, 200);
  const extrano = await llamar(fichajes, peticion({
    query: { centro: CM, desde: String(AHORA - 86400_000) }, headers: { 'x-device-id': 'dev_otro' },
  }));
  assert.equal(extrano.statusCode, 401);
});

test('fichajes: una red sin configurar no cuenta como «el local»', async () => {
  const res = await llamar(fichajes, peticion({ query: { centro: OTRO, desde: String(AHORA - 86400_000) } }));
  assert.equal(res.statusCode, 401);
});

test('fichajes: el resumen del panel es solo para responsables', async () => {
  const q = { resumen: 'panel', centro: CM, desde: String(AHORA - 86400_000), hasta: String(AHORA) };
  assert.equal((await llamar(fichajes, peticion({ query: q }))).statusCode, 401);
  assert.equal((await llamar(fichajes, peticion({ query: q, headers: paola() }))).statusCode, 403);
  assert.equal((await llamar(fichajes, peticion({ query: q, headers: encargado() }))).statusCode, 200);
});

// ── borrar fichajes ──────────────────────────────────────────────────────────
test('borrar: sin id no se borra nada, ni siendo gerencia', async () => {
  const res = await llamar(fichajes, peticion({ method: 'DELETE', headers: gerencia() }));
  assert.equal(res.statusCode, 400);
  const n = await db.execute('SELECT COUNT(*) AS n FROM fichajes');
  assert.equal(Number(n.rows[0].n), 5);
});

test('borrar: el empleado deshace su fichaje de hace un momento, no uno antiguo ni el de otro', async () => {
  const reciente = String(AHORA - 60_000);
  const viejo = String(AHORA - 3600_000);
  assert.equal((await llamar(fichajes, peticion({ method: 'DELETE', query: { id: viejo, empleado: 'Paola' }, headers: paola() }))).statusCode, 403);
  assert.equal((await llamar(fichajes, peticion({ method: 'DELETE', query: { id: String(AHORA - 1800_000), empleado: 'Albert' }, headers: paola() }))).statusCode, 403);
  assert.equal((await llamar(fichajes, peticion({ method: 'DELETE', query: { id: reciente, empleado: 'Paola' }, headers: paola() }))).statusCode, 200);
  const a = await db.execute("SELECT payload FROM evento_auditoria WHERE tipo_evento = 'FICHAJE_BORRADO'");
  assert.equal(a.rows.length, 1);
  assert.match(String(a.rows[0].payload), /Paola/);
});

test('borrar: el encargado no borra; gerencia sí, y queda apuntado', async () => {
  const id = String(AHORA - 1800_000);
  assert.equal((await llamar(fichajes, peticion({ method: 'DELETE', query: { id, empleado: 'Albert' }, headers: encargado() }))).statusCode, 403);
  assert.equal((await llamar(fichajes, peticion({ method: 'DELETE', query: { id, empleado: 'Albert' }, headers: gerencia() }))).statusCode, 200);
  const a = await db.execute("SELECT COUNT(*) AS n FROM evento_auditoria WHERE tipo_evento = 'FICHAJE_BORRADO'");
  assert.equal(Number(a.rows[0].n), 2);
});

// ── horarios ─────────────────────────────────────────────────────────────────
test('horarios: sin sesión, 401; el diagnóstico, solo responsables', async () => {
  assert.equal((await llamar(horarios, peticion({ query: { centro: CM } }))).statusCode, 401);
  assert.equal((await llamar(horarios, peticion({ query: { diagnostico: '1' }, headers: paola() }))).statusCode, 403);
});

test('horarios: el empleado ve lo suyo y el de su centro, no el de otro centro', async () => {
  assert.equal((await llamar(horarios, peticion({ query: { empleado: 'Paola' }, headers: paola() }))).statusCode, 200);
  const centro = await llamar(horarios, peticion({ query: { centro: CM, semana: '2026-W50' }, headers: paola() }));
  assert.equal(centro.statusCode, 200);
  assert.ok(centro.body.some((h) => h.empleado === 'Albert'));
  assert.equal((await llamar(horarios, peticion({ query: { centro: OTRO }, headers: paola() }))).statusCode, 403);
  assert.equal((await llamar(horarios, peticion({ query: { empleado: 'Albert' }, headers: paola() }))).statusCode, 403);
});

test('horarios: el iPad del bar ve el cuadrante de hoy de su centro', async () => {
  const res = await llamar(horarios, peticion({ query: { centro: CM, fecha: '2026-12-08' }, headers: { 'x-device-id': 'dev_ipad' } }));
  assert.equal(res.statusCode, 200);
  const semana = await llamar(horarios, peticion({ query: { centro: CM, semana: '2026-W50' }, headers: { 'x-device-id': 'dev_ipad' } }));
  assert.equal(semana.statusCode, 403);
});

// ── solicitudes ──────────────────────────────────────────────────────────────
test('solicitudes: sin sesión, 401; un empleado solo ve las suyas', async () => {
  assert.equal((await llamar(solicitudes, peticion({ query: { estado: 'pendiente' } }))).statusCode, 401);
  const res = await llamar(solicitudes, peticion({ query: { estado: 'pendiente' }, headers: paola() }));
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.length === 1 && res.body[0].empleado === 'Paola');
  const ger = await llamar(solicitudes, peticion({ query: { estado: 'pendiente' }, headers: gerencia() }));
  assert.equal(ger.body.length, 2);
});

// ── empleados ────────────────────────────────────────────────────────────────
test('empleados: sin sesión, 401; un empleado ve nombre, centro y rol de su centro', async () => {
  assert.equal((await llamar(empleados, peticion({ query: { centro: CM } }))).statusCode, 401);
  const res = await llamar(empleados, peticion({ query: { centro: CM }, headers: paola() }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(Object.keys(res.body[0]).sort(), ['centro', 'nombre', 'rol']);
  assert.ok(!res.body.some((e) => e.nombre === 'Mare'));
  const ger = await llamar(empleados, peticion({ query: { centro: CM }, headers: gerencia() }));
  assert.ok('tiene_pin' in ger.body[0]);
});

test('empleados: el iPad del bar ve los nombres de su centro', async () => {
  const res = await llamar(empleados, peticion({ query: { centro: CM }, headers: { 'x-device-id': 'dev_ipad' } }));
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.some((e) => e.nombre === 'Paola'));
});
