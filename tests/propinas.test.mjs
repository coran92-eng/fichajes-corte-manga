// Reparto de propinas de 25 a 24: tarjeta + efectivo, repartido por las horas del
// horario validado de cada persona en el local (sin los días de ausencia).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.TURSO_DATABASE_URL = 'file:' + join(mkdtempSync(join(tmpdir(), 'propinas-')), 'p.db');
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { repartir, periodoDePropinas } = await import('../api/_propinas.js');
const { verHoy } = await import('../api/_hoy.js');

const db = createClient({ url: process.env.TURSO_DATABASE_URL });
const CM = 'Corte de Manga';
const OTRO = 'La Sastreria BCN';
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const PAOLA = { 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') };
let ahora = msDeMadrid('2026-12-26', '12:00');
const avisos = [];
const deps = { ahora: () => ahora, enviarPush: async (_db, a, c) => { avisos.push({ a, ...c }); return { enviados: 1 }; }, avisarTelegram: async () => {} };
const llamar = async (headers, { method = 'GET', query = {}, body = {} } = {}) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo: 'propinas', ...query }, body, headers }), res, deps);
  return res;
};

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Carlos', 'h2'], ['Jecko', 'h3'], ['Mare', 'h4']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '',
    corregido INTEGER NOT NULL DEFAULT 0, motivo TEXT NOT NULL DEFAULT '', device_id TEXT NOT NULL DEFAULT '')`);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre IN ('Paola','Carlos','Jecko')", args: [CM] });
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre = 'Mare'", args: [OTRO] });
  const H = (emp, fecha, e, s, estado = 'validado', centro = CM) => db.execute({
    sql: 'INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
    args: [emp, centro, fecha, e, s, 'x', estado],
  });
  // Periodo de diciembre: del 25 de noviembre al 24 de diciembre.
  await H('Paola', '2026-11-24', '10:00', '18:00');            // fuera (es del periodo anterior)
  await H('Paola', '2026-11-25', '10:00', '18:00');            // 8 h
  await H('Paola', '2026-12-24', '20:00', '02:00');            // 6 h: cruza medianoche, cuenta entero
  await H('Paola', '2026-12-25', '10:00', '18:00');            // fuera (es del siguiente)
  await H('Carlos', '2026-12-01', '10:00', '18:00');           // 8 h
  await H('Carlos', '2026-12-02', '10:00', '18:00');           // de baja ese día: no cuenta
  await H('Carlos', '2026-12-03', '10:00', '18:00', 'pendiente'); // sin validar: no cuenta, se avisa
  await H('Carlos', '2026-12-04', '10:00', '18:00', 'rechazado'); // rechazado: ni cuenta ni avisa
  await H('Jecko', '2026-12-10', '12:00', '19:00');            // 7 h
  await H('Jecko', '2026-12-20', '12:00', '19:00');            // baja abierta desde el 15: no cuenta
  await H('Mare', '2026-12-10', '10:00', '20:00', 'validado', OTRO); // otro local
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Carlos', '2026-12-02', '2026-12-02', 'baja')");
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Jecko', '2026-12-15', '', 'baja')");
});

test('el periodo va del 25 del mes anterior al 24', () => {
  assert.deepEqual(periodoDePropinas('2026-12'), { periodo: '2026-12', desde: '2026-11-25', hasta: '2026-12-24' });
  assert.deepEqual(periodoDePropinas('2027-01'), { periodo: '2027-01', desde: '2026-12-25', hasta: '2027-01-24' });
  assert.throws(() => periodoDePropinas('2026-13'));
});

test('se reparte al céntimo y la suma cuadra siempre', () => {
  const r = repartir(100000, [{ empleado: 'A', minutos: 2400 }, { empleado: 'B', minutos: 1200 }, { empleado: 'C', minutos: 450 }]);
  assert.equal(r.reduce((n, x) => n + x.importe_cent, 0), 100000);
  assert.deepEqual(r.map((x) => x.importe_cent), [59259, 29630, 11111]);
  const raro = repartir(1001, [{ empleado: 'A', minutos: 1 }, { empleado: 'B', minutos: 1 }, { empleado: 'C', minutos: 1 }]);
  assert.equal(raro.reduce((n, x) => n + x.importe_cent, 0), 1001);
});

test('gerencia ve el reparto: horas del horario validado del local, sin ausencias', async () => {
  const r = await llamar(ADMIN, { query: { centro: CM, periodo: '2026-12', tarjeta: '300,50', efectivo: '120' } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.equal(b.desde, '2026-11-25');
  assert.equal(b.hasta, '2026-12-24');
  assert.equal(b.total, 420.5);
  assert.deepEqual(b.personas.map((p) => [p.empleado, p.horas]), [['Carlos', 8], ['Jecko', 7], ['Paola', 14]]);
  assert.equal(b.personas.reduce((n, p) => Math.round((n + p.importe) * 100) / 100, 0), 420.5);
  assert.equal(b.personas.find((p) => p.empleado === 'Paola').importe, 203.0);
  assert.equal(b.sin_validar, 1, 'avisa del turno sin validar');
  assert.equal(b.estado, 'abierto');
});

test('lo ven gerencia y el encargado; nadie más', async () => {
  assert.equal((await llamar(ENC, { query: { centro: CM, periodo: '2026-12' } })).statusCode, 200);
  assert.equal((await llamar(PAOLA, { query: { centro: CM, periodo: '2026-12' } })).statusCode, 403);
  assert.equal((await llamar({}, { query: { centro: CM, periodo: '2026-12' } })).statusCode, 403);
  const p = await llamar(PAOLA, { method: 'POST', query: { accion: 'proponer' }, body: { centro: CM, periodo: '2026-12', tarjeta: '1' } });
  assert.equal(p.statusCode, 403);
});

test('no se cierra antes de que acabe el periodo, ni sin importe', async () => {
  ahora = msDeMadrid('2026-12-24', '23:00');
  const pronto = await llamar(ADMIN, { method: 'POST', query: { accion: 'cerrar' }, body: { centro: CM, periodo: '2026-12', tarjeta: '300', efectivo: '100' } });
  assert.equal(pronto.statusCode, 409);
  assert.match(pronto.body.error, /24/);
  ahora = msDeMadrid('2026-12-25', '10:00');
  const cero = await llamar(ADMIN, { method: 'POST', query: { accion: 'cerrar' }, body: { centro: CM, periodo: '2026-12', tarjeta: '0', efectivo: '' } });
  assert.equal(cero.statusCode, 400);
});

test('el encargado mete los importes y lo envía; no puede validarlo', async () => {
  ahora = msDeMadrid('2026-12-24', '23:00');
  assert.equal((await llamar(ENC, { method: 'POST', query: { accion: 'proponer' }, body: { centro: CM, periodo: '2026-12', tarjeta: '300' } })).statusCode, 409, 'antes del 25 no');
  ahora = msDeMadrid('2026-12-25', '10:00');
  assert.equal((await llamar(ENC, { method: 'POST', query: { accion: 'proponer' }, body: { centro: CM, periodo: '2026-12', tarjeta: '0' } })).statusCode, 400);
  const p = await llamar(ENC, { method: 'POST', query: { accion: 'proponer' }, body: { centro: CM, periodo: '2026-12', tarjeta: '290', efectivo: '120', nota: 'caja' } });
  assert.equal(p.statusCode, 200, JSON.stringify(p.body));
  // Se puede corregir mientras no esté validado.
  const p2 = await llamar(ENC, { method: 'POST', query: { accion: 'proponer' }, body: { centro: CM, periodo: '2026-12', tarjeta: '300,50', efectivo: '120', nota: 'TPV + caja' } });
  assert.equal(p2.statusCode, 200);
  const visto = await llamar(ADMIN, { query: { centro: CM, periodo: '2026-12' } });
  assert.equal(visto.body.estado, 'propuesto');
  assert.deepEqual([visto.body.propuesta.tarjeta, visto.body.propuesta.efectivo, visto.body.propuesta.por], [300.5, 120, 'encargado']);
  assert.equal(visto.body.total, 420.5, 'gerencia lo ve ya con los importes del encargado');
  const av = (await db.execute("SELECT titulo FROM avisos_gerencia WHERE tipo = 'propinas_por_validar'")).rows;
  assert.ok(av.length >= 1 && /propinas/i.test(av[0].titulo));
  const hoy = await verHoy(db, ahora);
  assert.deepEqual(hoy.propinas.map((x) => [x.centro, x.periodo, x.total]), [[CM, '2026-12', 420.5]]);
  assert.equal((await llamar(ENC, { method: 'POST', query: { accion: 'cerrar' }, body: { centro: CM, periodo: '2026-12' } })).statusCode, 403);
  assert.equal((await llamar(ENC, { method: 'POST', query: { accion: 'reabrir' }, body: { centro: CM, periodo: '2026-12' } })).statusCode, 403);
});

test('al validar queda fijo, se avisa a cada uno y cada uno ve solo lo suyo', async () => {
  // Validar sin tocar nada usa lo que puso el encargado.
  const c = await llamar(ADMIN, { method: 'POST', query: { accion: 'cerrar' }, body: { centro: CM, periodo: '2026-12' } });
  assert.equal(c.statusCode, 200, JSON.stringify(c.body));
  assert.deepEqual(avisos.filter((a) => /reparto de propinas/i.test(a.titulo || '')).map((a) => a.a).flat().sort(), ['Carlos', 'Jecko', 'Paola']);
  // Después de cerrar, un cambio en el horario no mueve el reparto.
  await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Paola', ?, '2026-12-05', '10:00', '20:00', 'x', 'validado', 1)", args: [CM] });
  const visto = await llamar(ADMIN, { query: { centro: CM, periodo: '2026-12' } });
  assert.equal(visto.body.estado, 'cerrado');
  assert.equal(visto.body.personas.find((p) => p.empleado === 'Paola').horas, 14);
  assert.equal(visto.body.nota, 'TPV + caja');
  // Paola, en «Mis horas», ve su parte y no la de los demás.
  const res = respuesta();
  await atenderModulo(db, peticion({ query: { modulo: 'mis-horas', mes: '2026-12' }, headers: PAOLA }), res, deps);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.propinas.map((p) => [p.periodo, p.horas, p.importe, p.total]), [['2026-12', 14, 203, 420.5]]);
  assert.ok(!JSON.stringify(res.body.propinas).includes('Carlos'));
  assert.equal((await verHoy(db, ahora)).propinas.length, 0, 'ya no está por validar');
  const tarde = await llamar(ENC, { method: 'POST', query: { accion: 'proponer' }, body: { centro: CM, periodo: '2026-12', tarjeta: '1' } });
  assert.equal(tarde.statusCode, 409, 'validado, el encargado ya no lo cambia');
});

test('reabrir lo vuelve a calcular con el horario de ahora (y deja de verse en «Mis horas»)', async () => {
  const r = await llamar(ADMIN, { method: 'POST', query: { accion: 'reabrir' }, body: { centro: CM, periodo: '2026-12' } });
  assert.equal(r.statusCode, 200);
  const visto = await llamar(ADMIN, { query: { centro: CM, periodo: '2026-12' } });
  assert.equal(visto.body.estado, 'abierto');
  assert.equal(visto.body.personas.find((p) => p.empleado === 'Paola').horas, 24);
  assert.equal(visto.body.tarjeta, 300.5, 'recuerda los importes puestos');
  const res = respuesta();
  await atenderModulo(db, peticion({ query: { modulo: 'mis-horas', mes: '2026-12' }, headers: PAOLA }), res, deps);
  assert.deepEqual(res.body.propinas, []);
  const audit = (await db.execute("SELECT tipo_evento FROM evento_auditoria WHERE tipo_evento LIKE 'PROPINAS%' ORDER BY id")).rows.map((x) => x.tipo_evento);
  assert.deepEqual(audit, ['PROPINAS_PROPUESTAS', 'PROPINAS_PROPUESTAS', 'PROPINAS_CERRADAS', 'PROPINAS_REABIERTAS']);
});
