// Nadie ficha por nadie: cada persona ficha desde su móvil, con su PIN (sesión) y
// leyendo el código de la tablet. La tablet del bar solo enseña el código.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'movil-')), 'm.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado, emitirTokenQr } = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;

const CM = 'Corte de Manga';
const db = createClient({ url: URL_BD });
const llamar = async (h, req) => { const res = respuesta(); await h(req, res); return res; };
const qrDeAhora = () => emitirTokenQr(CM).token;
let n = 0;
const fichar = (empleado, headers = {}, extra = {}) => llamar(fichajes, peticion({
  method: 'POST', headers,
  body: { empleado, tipo: n++ % 2 ? 'salida' : 'entrada', fecha: '2026-12-08', hora: '18:00:00', timestamp: Date.now(), centro: CM, ...extra },
}));

before(async () => {
  await crearEmpleados(db, [['Carlos', 'hash-carlos'], ['Paola', 'hash-paola']]);
  await db.execute({ sql: "INSERT INTO empleados (nombre, centro, pin_hash) VALUES ('Nuevo', ?, '')", args: [CM] });
  await initSchema(db);
  await llamar(fichajes, peticion({ headers: { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') } }));
  await db.execute({ sql: 'INSERT OR IGNORE INTO centros_cfg (centro) VALUES (?)', args: [CM] });
  await db.execute({ sql: "UPDATE centros_cfg SET dispositivos_confianza = 'dev_tablet', fichaje_solo_confianza = 0 WHERE centro = ?", args: [CM] });
});

test('la tablet del bar ya no ficha a quien toques', async () => {
  const r = await fichar('Carlos', { 'x-device-id': 'dev_tablet' }, { device_id: 'dev_tablet' });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.motivo, 'identidad');
});

test('ni con la contraseña del encargado: no hay excepción para fichar por otro', async () => {
  const tablet = await fichar('Carlos', { 'x-device-id': 'dev_tablet' }, { device_id: 'dev_tablet', password_responsable: 'enc' });
  assert.equal(tablet.statusCode, 403);
  const movilAjeno = await fichar('Carlos', { 'x-device-id': 'dev_movil_paola', 'x-sesion': emitirSesionEmpleado('Paola', 'hash-paola') },
    { qr: qrDeAhora(), password_responsable: 'adm' });
  assert.equal(movilAjeno.statusCode, 403, 'la sesión de Paola no ficha a Carlos');
});

test('desde su móvil, con su sesión y el código de la tablet, sí', async () => {
  const sinCodigo = await fichar('Carlos', { 'x-device-id': 'dev_movil_carlos', 'x-sesion': emitirSesionEmpleado('Carlos', 'hash-carlos') });
  assert.equal(sinCodigo.statusCode, 403);
  assert.equal(sinCodigo.body.motivo, 'qr');
  const bien = await fichar('Carlos', { 'x-device-id': 'dev_movil_carlos', 'x-sesion': emitirSesionEmpleado('Carlos', 'hash-carlos') }, { qr: qrDeAhora() });
  assert.equal(bien.statusCode, 201, JSON.stringify(bien.body));
});

test('sin PIN no se ficha: se le asigna uno antes', async () => {
  const r = await fichar('Nuevo', { 'x-device-id': 'dev_movil_nuevo' }, { qr: qrDeAhora() });
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.motivo, 'sin_pin');
  assert.match(r.body.error, /PIN/);
});

test('el antiguo modo «solo tablet» ya no deja a todos sin fichar (solo sigue apagando Telegram)', async () => {
  await db.execute({ sql: 'UPDATE centros_cfg SET fichaje_solo_confianza = 1 WHERE centro = ?', args: [CM] });
  try {
    const r = await fichar('Paola', { 'x-device-id': 'dev_movil_paola', 'x-sesion': emitirSesionEmpleado('Paola', 'hash-paola') }, { qr: qrDeAhora() });
    assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  } finally {
    await db.execute({ sql: 'UPDATE centros_cfg SET fichaje_solo_confianza = 0 WHERE centro = ?', args: [CM] });
  }
});
