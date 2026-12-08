// Equipo: la ficha de cada persona en una pantalla, y lo pendiente del panel antiguo en «Hoy».
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { verHoy } = await import('../api/_hoy.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const AHORA = msDeMadrid('2026-12-08', '12:00');
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const llamar = async (headers, query) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ query, headers }), res, { ahora: () => AHORA });
  return res;
};

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', '']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, ?, 1)', args: ['Paola', CM, 'sala', 28] });
  const F = (tipo, fecha, hora) => db.execute({ sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES ('Paola', ?, ?, ?, ?, ?)", args: [tipo, fecha, hora, msDeMadrid(fecha, hora), CM] });
  await F('entrada', '2026-12-02', '10:00'); await F('salida', '2026-12-02', '18:00');
  const H = (emp, fecha, estado, semana) => db.execute({
    sql: 'INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
    args: [emp, CM, fecha, '10:00', '18:00', semana, estado],
  });
  await H('Paola', '2026-12-10', 'validado', '2026-W50');
  await H('Albert', '2026-12-15', 'pendiente', '2026-W51'); // hecho a mano, sin validar
  await H('Paola', '2026-12-16', 'pendiente', '2026-W51');
  await H('Paola', '2026-12-22', 'pendiente', '2026-W52'); // generado por el motor: ya sale en «Horarios por validar»
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2026-12-21', 0, 0, 'generada')", args: [CM] });
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Paola', '2026-12-24', '2026-12-26', 'vacaciones')");
});

test('la ficha de una persona lo junta todo: datos, contrato, horas del mes, saldo, ausencias y próximos turnos', async () => {
  const r = await llamar(ADMIN, { modulo: 'persona', nombre: 'Paola' });
  assert.equal(r.statusCode, 200);
  const p = r.body;
  assert.equal(p.nombre, 'Paola');
  assert.equal(p.tiene_pin, true);
  assert.equal(p.ficha.horas_contrato, 28);
  assert.equal(p.mes.trabajado_h, 8);
  assert.equal(p.saldo.vacaciones.planificadas, 3);
  assert.deepEqual(p.ausencias.map((a) => a.desde), ['2026-12-24']);
  assert.deepEqual(p.proximos.map((t) => t.fecha), ['2026-12-10'], 'solo turnos validados');
  assert.equal('pin_hash' in p, false, 'nunca el hash del PIN');
});

test('la lista del equipo: a quién le falta PIN o ficha, y sus horas del mes', async () => {
  const r = await llamar(ADMIN, { modulo: 'equipo', centro: CM });
  assert.equal(r.statusCode, 200);
  const albert = r.body.personas.find((x) => x.nombre === 'Albert');
  assert.equal(albert.tiene_pin, false);
  assert.equal(albert.ficha, false);
  const paola = r.body.personas.find((x) => x.nombre === 'Paola');
  assert.equal(paola.contrato_semanal_h, 28);
  assert.equal(paola.trabajado_h, 8);
});

test('la ficha y el equipo son de gerencia', async () => {
  assert.equal((await llamar(ENC, { modulo: 'persona', nombre: 'Paola' })).statusCode, 403);
  assert.equal((await llamar(ENC, { modulo: 'equipo', centro: CM })).statusCode, 403);
  assert.equal((await llamar(ADMIN, { modulo: 'persona', nombre: 'Nadie' })).statusCode, 404);
});

test('«Hoy» enseña los horarios hechos a mano que esperan validación (no los del generador, que ya salen)', async () => {
  const h = await verHoy(db, AHORA);
  assert.deepEqual(h.horariosManuales.map((s) => [s.centro, s.lunes, s.turnos]), [[CM, '2026-12-14', 2]]);
  assert.ok(h.pendientes >= 1);
});
