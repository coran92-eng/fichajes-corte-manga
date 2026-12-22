// Copia de seguridad: todas las tablas sin secretos, por trozos, y restaurar solo en una base vacía.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { peticion, respuesta, crearEmpleados } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';
const dir = mkdtempSync(join(tmpdir(), 'copia-'));
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'origen.db')}`;
process.env.TURSO_AUTH_TOKEN = 'sin-uso';

const { initSchema, emitirSesionResponsable, guardarPinAdmin } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { default: mantenimiento } = await import('../api/mantenimiento.js');

const db = createClient({ url: process.env.TURSO_DATABASE_URL });
const gerencia = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const pedir = async (query, headers = gerencia) => {
  const res = respuesta();
  await mantenimiento(peticion({ query, headers }), res);
  return res;
};

before(async () => {
  await crearEmpleados(db, [['Paola', 'HASH-SECRETO']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await guardarPinAdmin(db, '123456');
  await db.execute("INSERT INTO horario_config (clave, valor) VALUES ('vapid', 'LLAVE-SECRETA-PUSH'), ('llave_motor', 'LLAVE-SECRETA-MOTOR'), ('aviso_tarde', '10')");
  await db.execute("INSERT INTO push_suscripciones (endpoint, empleado, p256dh, auth, creado_en) VALUES ('https://push/SECRETO', 'Paola', 'P-SECRETO', 'A-SECRETO', 1)");
  await db.execute("INSERT INTO centros_cfg (centro, dispositivos_confianza) VALUES ('Prueba', 'IPAD-SECRETO')");
  await db.execute(`CREATE TABLE fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', device_id TEXT NOT NULL DEFAULT '')`);
  for (let i = 0; i < 1203; i++) {
    await db.execute({ sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, device_id) VALUES ('Paola', 'entrada', '2026-12-01', '10:00:00', ?, 'IPAD-SECRETO')", args: [i] });
  }
  await db.execute('DELETE FROM fichajes WHERE id = 1203');
});

/** Lo mismo que hace la pantalla: índice y luego cada tabla por trozos. */
async function descargar() {
  const i = await pedir({ accion: 'copia-indice' });
  assert.equal(i.statusCode, 200, JSON.stringify(i.body));
  const copia = { ...i.body, tablas: [] };
  let trozos = 0;
  for (const t of i.body.tablas) {
    const filas = [];
    let desde = 0, columnas = [];
    while (desde !== null) {
      const r = await pedir({ accion: 'copia-tabla', tabla: t.nombre, desde: String(desde) });
      assert.equal(r.statusCode, 200, JSON.stringify(r.body));
      assert.ok(JSON.stringify(r.body).length < 4_000_000);
      columnas = r.body.columnas; filas.push(...r.body.filas); desde = r.body.siguiente; trozos++;
    }
    copia.tablas.push({ ...t, columnas, filas });
  }
  return { copia, trozos };
}

test('la copia solo la baja gerencia', async () => {
  for (const accion of ['copia-indice', 'copia-tabla', 'registro-csv']) {
    assert.equal((await pedir({ accion, tabla: 'empleados' }, {})).statusCode, 403);
    assert.equal((await pedir({ accion, tabla: 'empleados' }, { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') })).statusCode, 403);
  }
  assert.equal((await pedir({ accion: 'copia-tabla', tabla: 'no_existe' })).statusCode, 404);
});

test('ida y vuelta: todas las filas, sin secretos, y restaurada en una base vacía', async () => {
  const { copia, trozos } = await descargar();
  const texto = JSON.stringify(copia);
  assert.ok(!/SECRET/.test(texto), 'ni PIN, ni llaves, ni el identificador del iPad');
  const { rows } = await db.execute("SELECT valor FROM mantenimiento WHERE clave = 'pin_admin'");
  assert.ok(!texto.includes(rows[0].valor));
  assert.ok(trozos > copia.tablas.length, 'las tablas grandes van en varios trozos');
  assert.equal(copia.tablas.find((t) => t.nombre === 'fichajes').filas.length, 1202);

  const fichero = join(dir, 'copia.json');
  writeFileSync(fichero, texto);
  const url = `file:${join(dir, 'destino.db')}`;
  const restaurar = () => execFileSync(process.execPath, ['scripts/restaurar-copia.mjs', fichero],
    { env: { ...process.env, TURSO_DATABASE_URL: url }, encoding: 'utf8', stdio: 'pipe' });
  restaurar();
  const otra = createClient({ url });
  assert.equal(Number((await otra.execute('SELECT COUNT(*) AS n FROM fichajes')).rows[0].n), 1202);
  const paola = (await otra.execute("SELECT nombre, pin_hash FROM empleados")).rows[0];
  assert.deepEqual([paola.nombre, paola.pin_hash], ['Paola', '']);
  assert.equal((await otra.execute("SELECT valor FROM horario_config WHERE clave = 'aviso_tarde'")).rows[0].valor, '10');
  // Los números no se reutilizan: la auditoría los cita.
  const r = await otra.execute("INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp) VALUES ('x', 'entrada', 'f', 'h', 1)");
  assert.equal(Number(r.lastInsertRowid), 1204);
  assert.throws(restaurar, /ya tiene datos/);
});
