// Quitar desde otro aparato un iPad marcado por error (Coran, 18 dic 2026: «he marcado el iPad que no
// era, en el local que no era, con la red que no era», y no sabe la contraseña de encargado para
// entrar en ese iPad). Antes solo se podía quitar «este aparato», estando en él.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'aparatos-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const { emitirSesionResponsable, initSchema, getCentroCfg } = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;
const db = createClient({ url: URL_BD });
const CM = 'Corte de Manga';
const WIFI = '81.40.1.2';
const ADMIN = () => ({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') });
const red = async ({ method = 'GET', query = {}, headers = {} } = {}) => {
  const res = respuesta();
  await fichajes(peticion({ method, query: { modulo: 'red', centro: CM, ...query }, headers: { 'x-forwarded-for': WIFI, ...headers } }), res);
  return res;
};

before(async () => {
  await initSchema(db);
  await getCentroCfg(db, CM);
  await db.execute({ sql: 'UPDATE centros_cfg SET ips_autorizadas = ? WHERE centro = ?', args: [WIFI, CM] });
  // Dos iPads marcados en el local, estando en su wifi: el bueno y el que no era.
  for (const id of ['dev_ipadbueno', 'dev_ipadmalo']) {
    const r = await red({ method: 'POST', query: { recurso: 'dispositivo' }, headers: { ...ADMIN(), 'x-device-id': id } });
    assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  }
});

test('la pantalla de la red lista cada aparato de confianza del local, con cuándo se marcó', async () => {
  const r = await red({ headers: { ...ADMIN(), 'x-device-id': 'dev_movilcoran' } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.body.dispositivos, ['dev_ipadbueno', 'dev_ipadmalo']);
  const info = r.body.dispositivos_info;
  assert.deepEqual(info.map((d) => d.id), ['dev_ipadbueno', 'dev_ipadmalo']);
  assert.ok(info.every((d) => Number(d.marcado_en) > 0), 'con la fecha en que se marcó');
  assert.ok(info.every((d) => d.este === false));
});

test('gerencia quita el que no era desde su móvil, sin estar en el local; solo gerencia o encargado', async () => {
  const fuera = { 'x-forwarded-for': '88.1.1.1', 'x-device-id': 'dev_movilcoran' };
  const sinSesion = await red({ method: 'DELETE', query: { recurso: 'dispositivo', id: 'dev_ipadmalo' }, headers: fuera });
  assert.equal(sinSesion.statusCode, 403);
  const r = await red({ method: 'DELETE', query: { recurso: 'dispositivo', id: 'dev_ipadmalo' }, headers: { ...ADMIN(), ...fuera } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.dispositivos, ['dev_ipadbueno']);
  const ya = await red({ headers: { 'x-device-id': 'dev_ipadmalo' } });
  assert.equal(ya.body.es_de_confianza, false, 'el iPad quitado ya no es el del local');
});
