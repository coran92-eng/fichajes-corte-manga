// Resumen de los lunes (cron): la semana pasada son 7 días de calendario, no 8.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

const url = 'file:' + join(mkdtempSync(join(tmpdir(), 'horarios-')), 'prueba.db');
Object.assign(process.env, { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: 'x', TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' });
process.env.CRON_SECRET = 'cron';
delete process.env.TELEGRAM_EMPLEADOS_BOT_TOKEN;

const { initSchema, getCentroCfg } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const handler = (await import('../api/aviso-diario.js')).default;

test('el lunes, las horas esperadas son las de lunes a domingo (40 h, no 45,7)', async (t) => {
  const db = createClient({ url });
  const CM = 'Corte de Manga';
  await crearEmpleados(db, [['Jecko', 'h']]);
  await initSchema(db);
  await getCentroCfg(db, CM);
  await prepararEsquemaHorarios(db, { forzar: true });
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '')`);
  await db.execute("INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES ('Jecko', 'Corte de Manga', 'cocina', 40, 1)");
  for (const f of ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-26']) {
    for (const [tipo, hora] of [['entrada', '10:00'], ['salida', '18:00']]) {
      await db.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)', args: ['Jecko', tipo, f, hora, msDeMadrid(f, hora), CM] });
    }
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 28, 6, 5) });
  const mensajes = [];
  t.mock.method(globalThis, 'fetch', async (_url, o) => {
    mensajes.push(JSON.parse(o.body).text || '');
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  });
  const res = respuesta();
  await handler(peticion({ headers: { authorization: 'Bearer cron' } }), res);
  assert.deepEqual(res.body.fallos, []);
  const semanal = mensajes.find((m) => /Resumen de la semana/.test(m));
  assert.match(semanal, /Jecko: 40 h de 40$/m);
});
