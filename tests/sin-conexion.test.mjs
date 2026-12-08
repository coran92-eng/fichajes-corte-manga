// Fichar sin cobertura: el móvil guarda el fichaje con su hora y lo manda al volver la red.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'sin-conexion-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const { emitirSesionEmpleado, emitirSesionResponsable, initSchema, getCentroCfg } = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;

const CM = 'Corte de Manga';
const db = createClient({ url: URL_BD });
const PAOLA = () => ({ 'x-sesion': emitirSesionEmpleado('Paola', 'h1') });
const llamar = async (req) => { const res = respuesta(); await fichajes(req, res); return res; };
const fichar = (body, headers = PAOLA()) => llamar(peticion({
  method: 'POST', headers, body: { empleado: 'Paola', centro: CM, tipo: 'entrada', fecha: '2000-01-01', hora: '00:00:00', ...body },
}));
const fila = async (id) => (await db.execute({ sql: 'SELECT * FROM fichajes WHERE id = ?', args: [id] })).rows[0];

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1']]);
  await initSchema(db);
  await llamar(peticion({ headers: { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') } })); // crea las tablas
  await getCentroCfg(db, CM);
});

test('con red, la hora la pone el servidor si el reloj del móvil va desajustado', async () => {
  const antes = Date.now();
  const r = await fichar({ timestamp: antes - 3600_000, id_cliente: 'reloj-1' });
  assert.equal(r.statusCode, 201);
  const f = await fila(r.body.id);
  assert.ok(Math.abs(Number(f.timestamp) - antes) < 5000, 'no se puede fichar una hora antes cambiando el reloj del móvil');
  assert.equal(Number(r.body.timestamp), Number(f.timestamp), 'el móvil se queda con la hora buena (para «Deshacer»)');
  assert.notEqual(f.fecha, '2000-01-01', 'fecha y hora salen de la hora guardada, en hora de Madrid');
});

test('sin conexión: se guarda con la hora en que se fichó y se avisa para revisarlo', async () => {
  const cuando = Date.now() - 40 * 60_000;
  const r = await fichar({ timestamp: cuando, sin_conexion: true, id_cliente: 'cola-1', tipo: 'salida' });
  assert.equal(r.statusCode, 201);
  const f = await fila(r.body.id);
  assert.equal(Number(f.timestamp), cuando);
  assert.equal(Number(f.sin_conexion), 1);
  assert.match(f.motivo, /sin conexión/i);
  const aviso = (await db.execute("SELECT nivel, titulo FROM avisos_gerencia WHERE tipo = 'sin_conexion'")).rows;
  assert.equal(aviso.length, 1);
  assert.match(aviso[0].titulo, /Paola fichó sin conexión/);
});

test('si llega dos veces el mismo fichaje (se cortó la respuesta), se guarda una sola vez', async () => {
  const r = await fichar({ timestamp: Date.now() - 40 * 60_000, sin_conexion: true, id_cliente: 'cola-1', tipo: 'salida' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.repetido, true);
  const n = (await db.execute("SELECT COUNT(*) AS n FROM fichajes WHERE id_cliente = 'cola-1'")).rows[0];
  assert.equal(Number(n.n), 1);
});

test('sin conexión no vale para fichajes de hace más de un día ni del futuro', async () => {
  const viejo = await fichar({ timestamp: Date.now() - 30 * 3600_000, sin_conexion: true, id_cliente: 'viejo' });
  assert.equal(viejo.statusCode, 422);
  assert.equal(viejo.body.motivo, 'sin_conexion_caducado');
  const futuro = await fichar({ timestamp: Date.now() + 3600_000, sin_conexion: true, id_cliente: 'futuro' });
  assert.equal(futuro.statusCode, 422);
});

test('sin conexión sigue haciendo falta saber quién ficha', async () => {
  const r = await fichar({ timestamp: Date.now() - 60_000, sin_conexion: true, id_cliente: 'anonimo' }, {});
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.motivo, 'identidad');
});

test('lo que se fichó sin conexión no se rechaza por llegar desde otra red, pero queda marcado', async () => {
  await db.execute({ sql: "UPDATE centros_cfg SET ips_autorizadas = 'red-del-bar' WHERE centro = ?", args: [CM] });
  const conRed = await fichar({ timestamp: Date.now(), id_cliente: 'fuera-1' });
  assert.equal(conRed.statusCode, 403, 'con red, desde fuera, se sigue rechazando');
  const sinRed = await fichar({ timestamp: Date.now() - 5 * 60_000, sin_conexion: true, id_cliente: 'fuera-2' });
  assert.equal(sinRed.statusCode, 201);
  await db.execute({ sql: "UPDATE centros_cfg SET ips_autorizadas = '' WHERE centro = ?", args: [CM] });
});
