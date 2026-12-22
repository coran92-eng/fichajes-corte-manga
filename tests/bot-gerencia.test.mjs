// El bot de gerencia: cerrado sin su clave, /hoy, aprobar una solicitud y no perder los botones si falla.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

const url = 'file:' + join(mkdtempSync(join(tmpdir(), 'horarios-')), 'prueba.db');
Object.assign(process.env, { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: 'x', TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1',
  TELEGRAM_WEBHOOK_SECRET: 'gancho', CRON_SECRET: 'c' });
delete process.env.TELEGRAM_EMPLEADOS_BOT_TOKEN;

const { initSchema, getCentroCfg } = await import('../api/_tareas-lib.js');
const { prepararSolicitudes, crearSolicitud } = await import('../api/solicitudes.js');
const { apuntarLatido } = await import('../api/_vigilancia.js');
const handler = (await import('../api/telegram-webhook.js')).default;

const db = createClient({ url });
const CM = 'Corte de Manga';
let llamadas = [];

before(async () => {
  await crearEmpleados(db, [['Jecko', 'h']]);
  await initSchema(db);
  await getCentroCfg(db, CM);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  await prepararSolicitudes(db);
});
beforeEach(() => { llamadas = []; });

async function mandar(t, body, secreto = 'gancho') {
  t.mock.method(globalThis, 'fetch', async (u, o) => {
    llamadas.push({ metodo: String(u).split('/').pop(), ...JSON.parse(o.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  });
  const res = respuesta();
  await handler(peticion({ method: 'POST', body, headers: secreto ? { 'x-telegram-bot-api-secret-token': secreto } : {} }), res);
  return res;
}
const texto = (s) => ({ message: { chat: { id: 1 }, text: s } });
const toque = (data) => ({ callback_query: { id: 'cb', data, message: { chat: { id: 1 }, message_id: 9 } } });
const nueva = async (extra = {}) => (await crearSolicitud(db, {
  empleado: 'Jecko', centro: CM, tipo_solicitud: 'crear', tipo_fichaje: 'entrada', fecha: '2026-12-20', hora_propuesta: '10:00', motivo: 'olvido', ...extra,
})).id;

test('sin secreto configurado no atiende a nadie (503); con uno equivocado, 401', async (t) => {
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  const sin = await mandar(t, texto('/hoy'), null);
  process.env.TELEGRAM_WEBHOOK_SECRET = 'gancho';
  assert.equal(sin.statusCode, 503);
  assert.equal((await mandar(t, texto('/hoy'), 'malo')).statusCode, 401);
  assert.equal(llamadas.length, 0);
});

test('/hoy contesta, y dice si el resumen diario no está saliendo', async (t) => {
  await apuntarLatido(db, 'aviso-diario', Date.now() - 50 * 3600_000);
  await mandar(t, texto('/hoy'));
  assert.ok(llamadas.some((l) => /El resumen diario no se completa desde/.test(l.text)));
  llamadas = [];
  await apuntarLatido(db, 'aviso-diario', Date.now());
  await mandar(t, texto('/hoy'));
  assert.ok(llamadas.length);
  assert.ok(!llamadas.some((l) => /resumen diario/.test(l.text)));
});

test('aprobar una solicitud crea el fichaje y quita los botones', async (t) => {
  const id = await nueva();
  await mandar(t, toque(`sol_aprobar:${id}`));
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM fichajes WHERE empleado = 'Jecko'")).rows[0].n, 1);
  assert.ok(llamadas.some((l) => l.metodo === 'editMessageReplyMarkup'));
  assert.ok(llamadas.some((l) => l.metodo === 'answerCallbackQuery' && l.text === 'Aprobada'));
});

test('si aprobar falla, los botones se quedan y se dice por qué', async (t) => {
  const id = await nueva({ tipo_fichaje: 'salida', fecha: '2026-12-01', hora_propuesta: '03:00' });
  await mandar(t, toque(`sol_aprobar:${id}`));
  assert.ok(!llamadas.some((l) => l.metodo === 'editMessageReplyMarkup'));
  assert.match(llamadas.find((l) => l.metodo === 'answerCallbackQuery').text, /No hay una entrada/);
  assert.equal((await db.execute({ sql: 'SELECT estado FROM solicitudes WHERE id = ?', args: [id] })).rows[0].estado, 'pendiente');
});
