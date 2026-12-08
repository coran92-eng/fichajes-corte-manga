// El iPad del bar se da de alta desde la propia pantalla de fichar: la contraseña de
// encargado da una sesión, con ella se registra el aparato, y desde ahí se ficha
// tocando el nombre aunque el local esté en modo «solo tablet».
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'ipad-')), 'i.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const { initSchema, emitirSesionResponsable } = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;
const auth = (await import('../api/auth.js')).default;

const CM = 'Corte de Manga';
const db = createClient({ url: URL_BD });
const llamar = async (h, req) => { const res = respuesta(); await h(req, res); return res; };
const fichar = (deviceId, extra = {}) => llamar(fichajes, peticion({
  method: 'POST', headers: { 'x-device-id': deviceId },
  body: { empleado: 'Carlos', tipo: 'salida', fecha: '2026-12-08', hora: '18:00:00', timestamp: Date.now(), centro: CM, device_id: deviceId, ...extra },
}));

before(async () => {
  await crearEmpleados(db, [['Carlos', 'hash-del-pin']]);
  await initSchema(db);
  await llamar(fichajes, peticion({ headers: { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') } }));
  await db.execute({ sql: 'INSERT OR IGNORE INTO centros_cfg (centro) VALUES (?)', args: [CM] });
  // Como en producción: modo «solo tablet» y otro aparato ya registrado.
  await db.execute({ sql: "UPDATE centros_cfg SET dispositivos_confianza = 'dev_antiguo', fichaje_solo_confianza = 1 WHERE centro = ?", args: [CM] });
});

test('un iPad sin dar de alta no ficha, ni con la contraseña del encargado', async () => {
  const sinNada = await fichar('dev_ipad_nuevo');
  assert.equal(sinNada.statusCode, 403);
  assert.equal(sinNada.body.motivo, 'identidad');
  const conClave = await fichar('dev_ipad_nuevo', { password_responsable: 'enc' });
  assert.equal(conClave.statusCode, 403);
  assert.equal(conClave.body.motivo, 'solo_tablet');
});

test('con la sesión que da la contraseña del encargado se da de alta, y ya ficha sin PIN', async () => {
  const a = await llamar(auth, peticion({ method: 'POST', query: { rol: 'responsable' }, body: { password: 'enc' } }));
  assert.equal(a.statusCode, 200);
  assert.ok(a.body.token);
  const alta = await llamar(fichajes, peticion({
    method: 'POST', query: { modulo: 'red', recurso: 'dispositivo', centro: CM },
    headers: { 'x-auth-token': a.body.token, 'x-device-id': 'dev_ipad_nuevo' }, body: { centro: CM, device_id: 'dev_ipad_nuevo' },
  }));
  assert.ok(alta.statusCode >= 200 && alta.statusCode < 300, JSON.stringify(alta.body));
  const cfg = (await db.execute({ sql: 'SELECT dispositivos_confianza FROM centros_cfg WHERE centro = ?', args: [CM] })).rows[0];
  assert.deepEqual(String(cfg.dispositivos_confianza).split(','), ['dev_antiguo', 'dev_ipad_nuevo'], 'el antiguo sigue');
  const ficha = await fichar('dev_ipad_nuevo');
  assert.ok(ficha.statusCode === 200 || ficha.statusCode === 201, JSON.stringify(ficha.body));
});

test('sin contraseña buena no se da de alta nada', async () => {
  const mal = await llamar(auth, peticion({ method: 'POST', query: { rol: 'responsable' }, body: { password: 'mala' } }));
  assert.equal(mal.statusCode, 401);
  const alta = await llamar(fichajes, peticion({
    method: 'POST', query: { modulo: 'red', recurso: 'dispositivo', centro: CM },
    headers: { 'x-device-id': 'dev_intruso' }, body: { centro: CM },
  }));
  assert.equal(alta.statusCode, 403);
});
