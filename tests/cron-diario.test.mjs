// El cron de la mañana: cerrado sin su clave, una sola vez al día, recupera lo semanal y vigila el motor.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

const url = 'file:' + join(mkdtempSync(join(tmpdir(), 'horarios-')), 'prueba.db');
Object.assign(process.env, { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: 'x', TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1',
  TELEGRAM_EMPLEADOS_BOT_TOKEN: 'e', CRON_SECRET: 'cron' });

const { initSchema, getCentroCfg } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const handler = (await import('../api/aviso-diario.js')).default;

const db = createClient({ url });
const CM = 'Corte de Manga';
let mensajes = [];
let caido = () => false;

before(async () => {
  await crearEmpleados(db, [['Jecko', 'h', '55'], ['Niko', 'h2', '66']]);
  await initSchema(db);
  await getCentroCfg(db, CM);
  await prepararEsquemaHorarios(db, { forzar: true });
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '')`);
  // Un fichaje por día de diciembre, para que haya siempre algo que resumir.
  for (let d = 7; d <= 31; d++) {
    const f = `2026-12-${String(d).padStart(2, '0')}`;
    for (const [tipo, hora] of [['entrada', '10:00'], ['salida', '18:00']]) {
      await db.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)', args: ['Jecko', tipo, f, hora, msDeMadrid(f, hora), CM] });
    }
    await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, creado_en) VALUES (?, ?, ?, '10:00', '18:00', 's', 1)", args: ['Jecko', CM, f] });
    await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, creado_en) VALUES (?, ?, ?, '12:00', '20:00', 's', 1)", args: ['Niko', CM, f] });
  }
});
beforeEach(() => { mensajes = []; caido = () => false; });

async function correr(t, dia, auth = 'Bearer cron') {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, dia, 6, 5) });
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (u, o) => {
    const b = JSON.parse(o.body);
    const bot = String(u).includes('/bote/') ? 'emp' : 'ger';
    if (caido(bot, b)) throw new Error('red caída');
    mensajes.push({ bot, chat: String(b.chat_id), texto: b.text || '' });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  });
  const res = respuesta();
  await handler(peticion({ headers: auth ? { authorization: auth } : {} }), res);
  return res;
}
const de = (re) => mensajes.filter((m) => re.test(m.texto));

test('sin CRON_SECRET no hace nada (503), y con uno malo tampoco (401)', async (t) => {
  delete process.env.CRON_SECRET;
  const sin = await correr(t, 14, 'Bearer undefined');
  process.env.CRON_SECRET = 'cron';
  assert.equal(sin.statusCode, 503);
  assert.equal((await correr(t, 14, 'Bearer otro')).statusCode, 401);
  assert.equal(mensajes.length, 0);
});

test('dos veces el mismo día: cada aviso sale una sola vez', async (t) => {
  await correr(t, 14); // lunes
  assert.equal(de(/Resumen de ayer/).length, 1);
  assert.equal(de(/Resumen de la semana/).length, 1);
  assert.equal(de(/Hoy tienes turno/).length, 2);
  mensajes = [];
  const r = await correr(t, 14);
  assert.equal(r.statusCode, 200);
  assert.equal(mensajes.length, 0);
});

test('lo que se quedó a medias se reintenta, sin repetir lo que sí salió', async (t) => {
  caido = (bot, b) => /Resumen de ayer/.test(b.text) || String(b.chat_id) === '66';
  const r = await correr(t, 15);
  assert.ok(r.body.fallos.length);
  assert.doesNotMatch(JSON.stringify(r.body), /red caída/);
  caido = () => false; mensajes = [];
  await correr(t, 15);
  assert.equal(de(/Resumen de ayer/).length, 1);
  assert.deepEqual(de(/Hoy tienes turno/).map((m) => m.chat), ['66']);
});

test('si el lunes no corrió, el martes llega el semanal y nada atrasado del diario ni de turnos', async (t) => {
  await correr(t, 20); // domingo
  mensajes = [];
  await correr(t, 22); // martes: el lunes 21 no hubo pasada
  assert.equal(de(/Resumen de la semana.*2026-12-14 a 2026-12-20/s).length, 1);
  assert.equal(de(/Resumen de ayer/).length, 1);
  assert.match(de(/Resumen de ayer/)[0].texto, /2026-12-21/);
  assert.match(de(/Resumen de ayer/)[0].texto, /no se completó/);
  assert.equal(de(/Hoy tienes turno/).length, 2);
  mensajes = [];
  await correr(t, 23);
  assert.equal(de(/Resumen de la semana/).length, 0);
  assert.doesNotMatch(de(/Resumen de ayer/)[0].texto, /no se completó/);
});

test('semana con el plazo vencido sin generar o colgada en «generando»: se avisa una vez', async (t) => {
  const semana = (lunes, estado, cierra, act) => db.execute({
    sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, actualizado_en) VALUES (?, ?, 1, ?, ?, ?)",
    args: [CM, lunes, cierra, estado, act],
  });
  const h = (dia, hora) => Date.UTC(2026, 11, dia, hora);
  await semana('2026-12-28', 'cerrada', h(23, 1), h(23, 1));
  await semana('2027-01-04', 'generando', h(23, 1), h(24, 1));
  await semana('2027-01-11', 'abierta', h(30, 1), h(20, 1));   // aún en plazo
  await semana('2027-01-18', 'generada', h(20, 1), h(20, 1));
  await correr(t, 24);
  assert.equal(de(/sin generar/).length, 2);
  mensajes = [];
  await correr(t, 25);
  assert.equal(de(/sin generar/).length, 0);
});
