// El bot del equipo: cerrado sin su clave, vincular con PIN, correcciones con las mismas reglas que la app
// y fichar por ubicación solo con una ubicación de verdad.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

const url = 'file:' + join(mkdtempSync(join(tmpdir(), 'horarios-')), 'prueba.db');
Object.assign(process.env, { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: 'x', TELEGRAM_EMPLEADOS_BOT_TOKEN: 'e',
  TELEGRAM_EMPLEADOS_WEBHOOK_SECRET: 'gancho', AUTH_SECRET: 'a' });
delete process.env.TELEGRAM_BOT_TOKEN;

const { initSchema, getCentroCfg, hashPin } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const handler = (await import('../api/telegram-empleados.js')).default;

const db = createClient({ url });
const CM = 'Corte de Manga';
let llamadas = [];

before(async () => {
  await crearEmpleados(db, [['Jecko', hashPin('Jecko', '123456')]]);
  await initSchema(db);
  await getCentroCfg(db, CM);
  await prepararEsquemaHorarios(db, { forzar: true });
  await db.execute("UPDATE centros_cfg SET ubicacion_lat = '41.38', ubicacion_lng = '2.16', radio_fichaje_m = 150");
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL DEFAULT '', motivo TEXT NOT NULL DEFAULT '')`);
});
beforeEach(() => { llamadas = []; });

async function mandar(t, body, secreto = 'gancho') {
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (u, o) => {
    llamadas.push(JSON.parse(o.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  });
  const res = respuesta();
  await handler(peticion({ method: 'POST', body, headers: secreto ? { 'x-telegram-bot-api-secret-token': secreto } : {} }), res);
  return res;
}
const texto = (s) => ({ message: { chat: { id: 7 }, text: s } });
const sitio = (extra = {}, location = {}) => ({ message: { chat: { id: 7 }, date: Math.floor(Date.now() / 1000),
  location: { latitude: 41.38, longitude: 2.16, horizontal_accuracy: 15, ...location }, ...extra } });
const cuenta = async (tabla) => (await db.execute(`SELECT COUNT(*) AS n FROM ${tabla}`)).rows[0].n;
const dicho = (re) => llamadas.some((l) => re.test(l.text || ''));

test('sin secreto configurado, 503; con uno equivocado, 401', async (t) => {
  delete process.env.TELEGRAM_EMPLEADOS_WEBHOOK_SECRET;
  const sin = await mandar(t, texto('123456'), null);
  process.env.TELEGRAM_EMPLEADOS_WEBHOOK_SECRET = 'gancho';
  assert.equal(sin.statusCode, 503);
  assert.equal((await mandar(t, texto('123456'), 'malo')).statusCode, 401);
  assert.equal(llamadas.length, 0);
});

test('vincularse con el PIN', async (t) => {
  await mandar(t, texto('123456'));
  assert.ok(dicho(/Listo, <b>Jecko/));
});

test('/corregir pasa las mismas validaciones que la app', async (t) => {
  await mandar(t, texto('/corregir 2026-02-31 salida 14:30 olvido'));
  assert.ok(dicho(/Fecha no válida/));
  await mandar(t, texto('/corregir 2026-12-20 salida 29:99 olvido'));
  assert.ok(dicho(/Hora no válida/));
  await mandar(t, texto(`/corregir 2026-12-20 salida 14:30 ${'x'.repeat(501)}`));
  assert.ok(dicho(/como mucho 500/));
  await mandar(t, texto('/corregir 2026-12-20 salida 1:30 olvido'));
  assert.ok(dicho(/Solicitud enviada/));
  assert.equal(await cuenta('solicitudes'), 1);
});

test('fichar: no vale reenviada, elegida a mano, sin precisión, imprecisa, de un sitio ni vieja', async (t) => {
  await mandar(t, texto('/fichar'));
  const malas = [
    sitio({ forward_date: 1 }), sitio({ forward_origin: { type: 'user' } }), sitio({ forward_sender_name: 'x' }),
    sitio({ venue: { title: 'El bar' } }), sitio({ via_bot: { id: 1 } }),
    sitio({}, { horizontal_accuracy: undefined }), sitio({}, { horizontal_accuracy: 600 }),
    sitio({ date: Math.floor(Date.now() / 1000) - 3600 }), sitio({}, { latitude: 41.40 }),
  ];
  for (const m of malas) await mandar(t, m);
  assert.equal(await cuenta('fichajes'), 0);
  await mandar(t, sitio({}, { live_period: 900 }));
  assert.equal(await cuenta('fichajes'), 1);
  assert.ok(dicho(/Registrado: tu entrada/));
});

test('/horas cuenta lo mismo que «Mis horas»: también lo hecho en otro local', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 2, 17, 12) });
  const { msDeMadrid } = await import('../api/_reloj.js');
  for (const [fecha, centro] of [['2027-03-15', CM], ['2027-03-16', 'La Sastreria BCN']]) {
    for (const [tipo, hora] of [['entrada', '10:00'], ['salida', '18:00']]) {
      await db.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)', args: ['Jecko', tipo, fecha, hora, msDeMadrid(fecha, hora), centro] });
    }
  }
  await mandar(t, texto('/horas'));
  assert.ok(dicho(/Esta semana: 16,0 h\nEste mes: 16,0 h/), JSON.stringify(llamadas.map((l) => l.text)));
});
