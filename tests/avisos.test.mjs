// Avisos por gravedad (fase 1 de gerencia) y el reloj que mira quién no ha fichado.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { prepararEsquemaHorarios } from '../api/_horarios-esquema.js';
import { crearEmpleados } from './ayuda.mjs';
import {
  GERENCIA, prepararAvisos, avisarGerencia, avisarPersona, pendientesDeResumen, marcarResumidos,
} from '../api/_avisos.js';
import { revisarReloj, msDeMadrid } from '../api/_reloj.js';
import { guardarSuscripcion, enviarPush } from '../api/_push.js';

const db = createClient({ url: ':memory:' });
const CM = 'Corte de Manga';
let pushes, telegrams;
const deps = {
  enviarPush: async (_db, a, carga) => { pushes.push({ a, ...carga }); return { enviados: a.includes(GERENCIA) && !hayGerencia ? 0 : 1 }; },
  avisarTelegram: async (html, opciones) => { telegrams.push({ html, opciones }); },
};
let hayGerencia = false;
const sub = (n) => ({ endpoint: `https://fcm.googleapis.com/${n}`, keys: { p256dh: 'p', auth: 'a' } });

before(async () => {
  await prepararEsquemaHorarios(db);
  await prepararAvisos(db);
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2'], ['Carlos', 'h3'], ['Niko', 'h4']]);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
    fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
});
beforeEach(() => { pushes = []; telegrams = []; hayGerencia = false; });

// ── avisarGerencia ────────────────────────────────────────────────────────────
test('silencio: no se guarda ni se manda nada', async () => {
  const r = await avisarGerencia(db, { nivel: 'silencio', tipo: 'fichaje', titulo: 'x', texto: 'y' }, deps);
  assert.equal(r.guardado, false);
  assert.equal(pushes.length + telegrams.length, 0);
});

test('resumen: se guarda para el resumen y no molesta ahora', async () => {
  const r = await avisarGerencia(db, { nivel: 'resumen', tipo: 'llegada_tarde', centro: CM, titulo: 'Paola llegó tarde', texto: '25 min' }, deps);
  assert.equal(r.guardado, true);
  assert.equal(pushes.length + telegrams.length, 0);
  const p = await pendientesDeResumen(db, 0);
  assert.ok(p.some((a) => a.titulo === 'Paola llegó tarde'));
});

test('al momento: push a gerencia si tiene el móvil dado de alta', async () => {
  hayGerencia = true;
  const r = await avisarGerencia(db, { nivel: 'momento', tipo: 'caja', centro: CM, titulo: 'Caja en rojo', texto: '-40 €', url: '/caja-admin.html' }, deps);
  assert.equal(r.push, 1);
  assert.deepEqual(pushes[0].a, [GERENCIA]);
  assert.equal(pushes[0].url, '/caja-admin.html');
  assert.equal(telegrams.length, 0);
});

test('al momento sin push de gerencia: llega por Telegram, con sus botones', async () => {
  const r = await avisarGerencia(db, {
    nivel: 'momento', tipo: 'tarea', titulo: 'Tarea vencida', texto: 'Cerrar caja',
    telegram: { html: '⏰ <b>Cerrar caja</b>', opciones: { reply_markup: { x: 1 } } },
  }, deps);
  assert.equal(r.telegram, true);
  assert.equal(telegrams[0].html, '⏰ <b>Cerrar caja</b>');
  assert.deepEqual(telegrams[0].opciones, { reply_markup: { x: 1 } });
});

test('la misma clave no avisa dos veces', async () => {
  hayGerencia = true;
  const a = { nivel: 'momento', tipo: 'no_ha_fichado', titulo: 'Albert no ha fichado', texto: 't', clave: 'k-unica' };
  await avisarGerencia(db, a, deps);
  const r = await avisarGerencia(db, a, deps);
  assert.equal(r.repetido, true);
  assert.equal(pushes.length, 1);
});

test('el resumen se marca como hecho y no se repite', async () => {
  const antes = await pendientesDeResumen(db, 0);
  await marcarResumidos(db, antes.map((a) => a.id));
  assert.equal((await pendientesDeResumen(db, 0)).length, 0);
});

test('avisarPersona: una sola vez por clave', async () => {
  await avisarPersona(db, 'Paola', { titulo: 'Hola', cuerpo: 'c', url: '/' }, 'p-1', deps);
  await avisarPersona(db, 'Paola', { titulo: 'Hola', cuerpo: 'c', url: '/' }, 'p-1', deps);
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0].a, ['Paola']);
});

test("los avisos a 'todos' no le llegan a gerencia", async () => {
  await guardarSuscripcion(db, GERENCIA, sub('g'));
  await guardarSuscripcion(db, 'Paola', sub('p'));
  const vistos = [];
  await enviarPush(db, 'todos', { titulo: 't' }, { enviar: async (s) => { vistos.push(s.endpoint); } });
  assert.deepEqual(vistos, ['https://fcm.googleapis.com/p']);
});

// ── reloj ─────────────────────────────────────────────────────────────────────
const H = (emp, fecha, ent, sal) => db.execute({
  sql: `INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en)
        VALUES (?, ?, ?, ?, ?, '2026-W50', 'validado', 1)`, args: [emp, CM, fecha, ent, sal],
});
const F = (emp, tipo, ms) => db.execute({
  sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, '2026-12-08', '00:00', ?, ?)",
  args: [emp, tipo, ms, CM],
});

test('msDeMadrid: 10:00 en Madrid en diciembre son las 9:00 UTC', () => {
  assert.equal(new Date(msDeMadrid('2026-12-08', '10:00')).toISOString(), '2026-12-08T09:00:00.000Z');
  assert.equal(new Date(msDeMadrid('2026-07-08', '10:00')).toISOString(), '2026-07-08T08:00:00.000Z');
});

test('reloj: avisa de quien no ha fichado 15 min después de su hora, una sola vez', async () => {
  hayGerencia = true;
  await H('Paola', '2026-12-08', '10:00', '18:00');
  await H('Albert', '2026-12-08', '10:00', '18:00');
  await F('Albert', 'entrada', msDeMadrid('2026-12-08', '09:58'));
  const pronto = await revisarReloj(db, msDeMadrid('2026-12-08', '10:10'), deps);
  assert.equal(pronto.noFichados, 0, 'a los 10 min aún no');
  const r = await revisarReloj(db, msDeMadrid('2026-12-08', '10:20'), deps);
  assert.equal(r.noFichados, 1);
  assert.ok(pushes.some((p) => p.a.includes(GERENCIA) && /Paola/.test(p.titulo)));
  assert.ok(pushes.some((p) => p.a[0] === 'Paola'), 'también se le avisa a ella');
  pushes = [];
  const otra = await revisarReloj(db, msDeMadrid('2026-12-08', '10:35'), deps);
  assert.equal(otra.noFichados, 0);
  assert.equal(pushes.length, 0);
});

test('reloj: sin salida, primero a la persona y luego a gerencia', async () => {
  hayGerencia = true;
  await F('Albert', 'salida', msDeMadrid('2026-12-08', '18:00'));
  await H('Carlos', '2026-12-08', '10:00', '18:00');
  await F('Carlos', 'entrada', msDeMadrid('2026-12-08', '10:00'));
  const r1 = await revisarReloj(db, msDeMadrid('2026-12-08', '18:35'), deps);
  assert.equal(r1.sinSalidaPersona, 1);
  assert.equal(r1.sinSalidaGerencia, 0);
  const r2 = await revisarReloj(db, msDeMadrid('2026-12-08', '21:05'), deps);
  assert.equal(r2.sinSalidaGerencia, 1);
  assert.ok(pushes.some((p) => p.a.includes(GERENCIA) && /Carlos/.test(p.titulo)));
});

test('reloj: un turno que acaba pasada la medianoche no salta antes de tiempo', async () => {
  await H('Niko', '2026-12-08', '17:00', '00:30');
  await F('Niko', 'entrada', msDeMadrid('2026-12-08', '17:00'));
  const r = await revisarReloj(db, msDeMadrid('2026-12-08', '23:50'), deps);
  assert.equal(r.sinSalidaPersona, 0);
});

test('reloj: sin horario, el olvido de desfichar salta a 1,5 veces su jornada media (Paola R., 20 h → 6 h)', async () => {
  const SB = 'La Sastreria BCN';
  await crearEmpleados(db, [['Paola R.', 'h9'], ['Sinficha', 'h10']]);
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Paola R.', ?, 'limpieza', 20)", args: [SB] });
  const entra = msDeMadrid('2026-12-09', '08:00');
  for (const n of ['Paola R.', 'Sinficha']) {
    await db.execute({ sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, 'entrada', '2026-12-09', '08:00', ?, ?)", args: [n, entra, SB] });
  }
  const sinSalida = () => pushes.filter((p) => p.a.includes(GERENCIA) && /no ha cerrado el turno/.test(p.titulo)).map((p) => p.titulo);
  await revisarReloj(db, msDeMadrid('2026-12-09', '13:50'), deps);
  assert.deepEqual(sinSalida(), [], 'a las 5 h 50 aún no');
  await revisarReloj(db, msDeMadrid('2026-12-09', '14:05'), deps);
  assert.deepEqual(sinSalida(), ['Paola R. no ha cerrado el turno'], 'a las 6 h, solo ella (sin ficha: 14 h)');
  assert.ok(pushes.some((p) => /más de 6 h/.test(p.cuerpo)));
});
