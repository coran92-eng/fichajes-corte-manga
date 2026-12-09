// «Hoy»: lo que espera una decisión de gerencia, en un solo sitio (fase 2).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { crearEmpleados } from './ayuda.mjs';
import { prepararEsquemaHorarios } from '../api/_horarios-esquema.js';
import { initSchema } from '../api/_tareas-lib.js';
import { avisarGerencia, GERENCIA } from '../api/_avisos.js';
import { verHoy, marcarVisto } from '../api/_hoy.js';
import { msDeMadrid } from '../api/_reloj.js';

const db = createClient({ url: ':memory:' });
const CM = 'Corte de Manga';
const AHORA = msDeMadrid('2026-12-09', '12:00');

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', ''], ['Cyrus', 'h3']]);
  await prepararEsquemaHorarios(db);
  await initSchema(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS solicitudes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, centro TEXT,
    tipo_solicitud TEXT, fichaje_id INTEGER, tipo_fichaje TEXT, fecha TEXT, hora_original TEXT DEFAULT '', hora_propuesta TEXT DEFAULT '',
    motivo TEXT, estado TEXT DEFAULT 'pendiente', nota_admin TEXT DEFAULT '', creado_en INTEGER, resuelto_en INTEGER)`);
  await db.execute(`CREATE TABLE IF NOT EXISTS turno_notas (id INTEGER PRIMARY KEY AUTOINCREMENT, centro TEXT, fecha_operativa TEXT,
    tipo TEXT, texto TEXT, autor TEXT, prioridad TEXT DEFAULT 'normal', estado TEXT, creado_en INTEGER)`);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
    fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
  await db.execute({ sql: 'INSERT OR IGNORE INTO centros_cfg (centro) VALUES (?)', args: [CM] });

  await db.execute({ sql: `INSERT INTO solicitudes (empleado, centro, tipo_solicitud, tipo_fichaje, fecha, hora_original, hora_propuesta, motivo, creado_en)
    VALUES ('Paola', ?, 'modificar', 'salida', '2026-12-08', '23:10', '23:40', 'Me quedé a cerrar', ?)`, args: [CM, AHORA] });
  await db.execute({ sql: `INSERT INTO solicitudes (empleado, centro, tipo_solicitud, tipo_fichaje, fecha, motivo, estado, creado_en)
    VALUES ('Albert', ?, 'crear', 'entrada', '2026-12-08', 'x', 'aprobada', ?)`, args: [CM, AHORA] });
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado, resumen) VALUES (?, '2027-01-11', 1, 2, 'generada', '{\"horas_sobrantes\":{\"Victor\":2}}')", args: [CM] });
  await db.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
    args: ['Paola', 'entrada', '2026-12-08', '10:00:00', AHORA - 26 * 3600_000, CM] });
  await db.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
    args: ['Cyrus', 'entrada', '2026-12-09', '11:00:00', AHORA - 3600_000, CM] });
  await db.execute({ sql: `INSERT INTO caja_turnos (centro, turno, fecha, empleado, estado, cierre_semaforo, cierre_dif_efectivo, cierre_dif_tarjeta, creado_en, actualizado_en)
    VALUES (?, 'tarde', '2026-12-08', 'Albert', 'cerrado', 'rojo', -42.5, 0, ?, ?)`, args: [CM, AHORA, AHORA] });
  await db.execute({ sql: `INSERT INTO caja_turnos (centro, turno, fecha, empleado, estado, cierre_semaforo, cierre_dif_efectivo, cierre_dif_tarjeta, creado_en, actualizado_en)
    VALUES (?, 'manana', '2026-12-08', 'Paola', 'cerrado', 'verde', 0, 0, ?, ?)`, args: [CM, AHORA, AHORA] });
  await db.execute({ sql: "INSERT INTO turno_notas (centro, fecha_operativa, tipo, texto, autor, estado, creado_en) VALUES (?, '2026-12-08', 'incidencia', 'Se ha roto el grifo', 'Paola', 'abierta', ?)", args: [CM, AHORA] });
  await avisarGerencia(db, { nivel: 'resumen', tipo: 'llegada_tarde', centro: CM, titulo: 'Albert llegó 20 min tarde', texto: 't' }, { ahora: () => AHORA - 3600_000 });
  await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, 40, 1)', args: ['Paola', CM, 'sala'] });
});

test('Hoy reúne lo que espera una decisión, cada cosa con lo necesario para resolverla', async () => {
  const h = await verHoy(db, AHORA);
  assert.equal(h.correcciones.length, 1);
  assert.equal(h.correcciones[0].hora_propuesta, '23:40');
  assert.equal(h.semanas.length, 1);
  assert.equal(h.semanas[0].lunes, '2027-01-11');
  assert.deepEqual(h.semanas[0].resumen.horas_sobrantes, { Victor: 2 });
  assert.deepEqual(h.sinCerrar.map((s) => s.empleado), ['Paola'], 'Cyrus entró hace 1 h: aún no cuenta');
  assert.equal(h.cajas.length, 1);
  assert.equal(h.cajas[0].semaforo, 'rojo');
  assert.equal(h.incidencias[0].texto, 'Se ha roto el grifo');
  assert.equal(h.paraRevisar[0].titulo, 'Albert llegó 20 min tarde');
  assert.deepEqual(h.dentro[CM], ['Cyrus'], 'Paola lleva 26 h sin cerrar: no cuenta como dentro');
});

test('Hoy avisa de lo que le falta al equipo: PIN y ficha de horario', async () => {
  const h = await verHoy(db, AHORA);
  assert.ok(h.equipo.sinPin.includes('Albert'));
  assert.ok(h.equipo.sinFicha.includes('Cyrus'));
  assert.ok(!h.equipo.sinFicha.includes('Paola'));
  assert.equal(h.equipo.avisosGerencia, 0);
  await db.execute({ sql: "INSERT INTO push_suscripciones (endpoint, empleado, p256dh, auth, creado_en) VALUES ('e', ?, 'p', 'a', 1)", args: [GERENCIA] });
  assert.equal((await verHoy(db, AHORA)).equipo.avisosGerencia, 1);
});

test('con una cuenta de local (Dani), Hoy enseña solo lo de sus locales; una ficha en otro local no lo mete en el horario automático', async () => {
  const SB = 'La Sastreria BCN';
  await crearEmpleados(db, [['Paola R.', 'h9'], ['Otra SB', 'h10']]);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre IN ('Paola R.', 'Otra SB')", args: [SB] });
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Paola R.', ?, 'limpieza', 20)", args: [SB] });
  await db.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
    args: ['Paola R.', 'entrada', '2026-12-09', '08:00:00', AHORA - 4 * 3600_000, SB] });
  const todo = await verHoy(db, AHORA);
  assert.ok(!todo.equipo.sinFicha.includes('Otra SB'), 'La Sastrería no usa el horario automático: no le falta ficha a nadie');
  assert.ok(todo.equipo.sinFicha.includes('Cyrus'));
  const suyo = await verHoy(db, AHORA, { locales: [SB] });
  assert.deepEqual(suyo.filtro, { locales: [SB] });
  assert.deepEqual(Object.keys(suyo.dentro), [SB]);
  for (const k of ['correcciones', 'semanas', 'sinCerrar', 'cajas', 'incidencias', 'paraRevisar', 'horariosManuales']) {
    assert.deepEqual(suyo[k], [], k);
  }
  assert.deepEqual(suyo.equipo.sinPin, [], 'Albert (sin PIN) es de Corte de Manga');
  assert.equal(suyo.pendientes, 0);
  assert.ok(todo.pendientes > 0);
});

test('Hoy avisa de quien no tiene local asignado (con «Sin asignar», el móvil usaba el último local que tenía)', async () => {
  await crearEmpleados(db, [['Sinlocal', 'h11']]);
  await db.execute("UPDATE empleados SET centro = '' WHERE nombre = 'Sinlocal'");
  assert.deepEqual((await verHoy(db, AHORA)).equipo.sinLocal, ['Sinlocal']);
  await db.execute("UPDATE empleados SET centro = 'La Sastreria BCN' WHERE nombre = 'Sinlocal'");
  assert.deepEqual((await verHoy(db, AHORA)).equipo.sinLocal, []);
});

test('«Visto» quita una caja de Hoy, y lo de «Para revisar» deja de salir', async () => {
  const antes = await verHoy(db, AHORA);
  await marcarVisto(db, 'caja', String(antes.cajas[0].id), AHORA);
  await marcarVisto(db, 'revisar', String(antes.paraRevisar[0].id), AHORA);
  const despues = await verHoy(db, AHORA);
  assert.equal(despues.cajas.length, 0);
  assert.equal(despues.paraRevisar.length, 0);
});

test('Todo en orden: sin nada pendiente, Hoy viene vacío y lo dice', async () => {
  const vacio = createClient({ url: ':memory:' });
  const h = await verHoy(vacio, AHORA);
  assert.equal(h.pendientes, 0);
});
