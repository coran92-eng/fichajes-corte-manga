// Fichar solo estando en el local: con su wifi o, si no, por ubicación dentro del radio
// (Coran, 9 dic 2026: Paola, limpieza de La Sastrería BCN, «solo puede fichar y desfichar con la
// wifi o estando en el propio local, físicamente, por localización»).
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'presencia-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const { emitirSesionEmpleado, emitirSesionResponsable, initSchema, getCentroCfg } = await import('../api/_tareas-lib.js');
const { prepararAvisos } = await import('../api/_avisos.js');
const fichajes = (await import('../api/fichajes.js')).default;

const SB = 'La Sastreria BCN';
const WIFI = '81.40.1.2';
const LOCAL = { lat: 41.38660, lng: 2.15970 };
const A_METROS = (m) => ({ lat: LOCAL.lat + m / 111_320, lng: LOCAL.lng });   // m metros al norte
const db = createClient({ url: URL_BD });
const SESION = () => ({ 'x-sesion': emitirSesionEmpleado('Paola R.', 'h1') });
const llamar = async (req) => { const res = respuesta(); await fichajes(req, res); return res; };
let n = 0;
const fichar = (body = {}, ip = '88.1.1.1') => llamar(peticion({
  method: 'POST', headers: { ...SESION(), 'x-forwarded-for': ip },
  body: { empleado: 'Paola R.', centro: SB, tipo: 'entrada', fecha: '2000-01-01', hora: '00:00:00', timestamp: Date.now(), id_cliente: `p-${++n}`, ...body },
}));
const avisos = async (tipo) => (await db.execute({ sql: 'SELECT nivel, titulo, texto FROM avisos_gerencia WHERE tipo = ? ORDER BY id', args: [tipo] })).rows;
const fila = async (id) => (await db.execute({ sql: 'SELECT * FROM fichajes WHERE id = ?', args: [id] })).rows[0];

before(async () => {
  await crearEmpleados(db, [['Paola R.', 'h1']]);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre = 'Paola R.'", args: [SB] });
  await initSchema(db);
  await llamar(peticion({ headers: { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') } }));
  await getCentroCfg(db, SB);
  await prepararAvisos(db);
  await db.execute({
    sql: `UPDATE centros_cfg SET ips_autorizadas = ?, ubicacion_lat = ?, ubicacion_lng = ?, radio_fichaje_m = 50
          WHERE LOWER(TRIM(centro)) = LOWER(TRIM(?))`,
    args: [WIFI, String(LOCAL.lat), String(LOCAL.lng), SB],
  });
});
beforeEach(async () => {
  await db.execute("DELETE FROM fichajes");
  await db.execute("DELETE FROM avisos_gerencia");
});

test('con la wifi del local ficha como siempre, sin pedir ubicación', async () => {
  const r = await fichar({}, WIFI);
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
});

test('fuera de la wifi y sin ubicación: se le pide la ubicación, sin avisar a nadie todavía', async () => {
  const r = await fichar();
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.motivo, 'red');
  assert.equal(r.body.pedir_ubicacion, true);
  assert.deepEqual(await avisos('fuera_del_local'), []);
});

test('fuera de la wifi pero dentro del local por ubicación: ficha y queda anotado a cuántos metros', async () => {
  const r = await fichar({ ubicacion: { ...A_METROS(20), precision: 15 } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  assert.match((await fila(r.body.id)).motivo, /por ubicación, a 20 m del local/i);
  assert.deepEqual(await avisos('fuera_del_local'), []);
});

test('lejos del local: no ficha y avisa al momento a gerencia, con la distancia', async () => {
  const r = await fichar({ ubicacion: { ...A_METROS(300), precision: 20 } });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.motivo, 'red');
  assert.equal(r.body.pedir_ubicacion, undefined);
  assert.match(r.body.error, /300 m/);
  const a = await avisos('fuera_del_local');
  assert.equal(a.length, 1);
  assert.equal(a[0].nivel, 'momento');
  assert.match(a[0].titulo, /Paola R\. ha intentado fichar fuera del local/);
  assert.match(a[0].texto, /entrada.*300 m/i);
});

test('sin ubicación (no la da o no se puede) o muy imprecisa: no ficha y avisa', async () => {
  const sin = await fichar({ ubicacion: { error: 'denegada' } });
  assert.equal(sin.statusCode, 403);
  assert.match(sin.body.error, /wifi del local|ubicación/i);
  const imprecisa = await fichar({ ubicacion: { ...A_METROS(10), precision: 900 } });
  assert.equal(imprecisa.statusCode, 403);
  assert.match(imprecisa.body.error, /precisa/i);
  const a = await avisos('fuera_del_local');
  assert.equal(a.length, 2);
  assert.match(a[0].texto, /sin dar la ubicación/i);
});

test('sin conexión con la ubicación de cuando fichó dentro del local: vale, sin aviso urgente', async () => {
  const r = await fichar({ sin_conexion: true, timestamp: Date.now() - 10 * 60_000, ubicacion: { ...A_METROS(15), precision: 20 } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  assert.deepEqual((await avisos('sin_conexion')).map((x) => x.nivel), ['resumen']);
});

test('sin conexión y sin wifi ni ubicación que lo confirme: se guarda marcado y avisa al momento', async () => {
  const r = await fichar({ sin_conexion: true, timestamp: Date.now() - 10 * 60_000, tipo: 'salida' });
  assert.equal(r.statusCode, 201);
  assert.match((await fila(r.body.id)).motivo, /no se ha podido comprobar que estuviera en el local/i);
  const a = await avisos('sin_conexion');
  assert.equal(a.length, 1);
  assert.equal(a[0].nivel, 'momento');
  assert.match(a[0].texto, /no se ha podido comprobar que estuviera en el local/i);
  // Si se manda ya desde la wifi del local, sí cuenta como comprobado.
  const desdeWifi = await fichar({ sin_conexion: true, timestamp: Date.now() - 5 * 60_000 }, WIFI);
  assert.equal(desdeWifi.statusCode, 201);
  assert.doesNotMatch((await fila(desdeWifi.body.id)).motivo, /no se ha podido comprobar/i);
});

test('la contraseña de responsable sigue sirviendo para una excepción', async () => {
  const r = await fichar({ password_responsable: 'enc', ubicacion: { ...A_METROS(300), precision: 20 } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
});
