// Horas para nóminas (fase 3 de gerencia): contrato, horario y trabajado por persona y mes.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';
import { prepararEsquemaHorarios } from '../api/_horarios-esquema.js';
import { prepararAvisos, GERENCIA } from '../api/_avisos.js';
import { msDeMadrid } from '../api/_reloj.js';
import { horasDelMes, horasDeRango, revisarNominas, lineasSemana } from '../api/_nominas.js';

const db = baseDePrueba();
const ENERO = msDeMadrid('2027-01-02', '09:00'); // con el mes de diciembre ya cerrado
const CM = 'Corte de Manga';
const F = (emp, tipo, fecha, hora) => db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
  args: [emp, tipo, fecha, hora, msDeMadrid(fecha, hora), CM],
});
const H = (emp, fecha, e, s, estado = 'validado') => db.execute({
  sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, 'x', ?, 1)",
  args: [emp, CM, fecha, e, s, estado],
});

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2'], ['Mare', 'h3']]);
  await db.execute("UPDATE empleados SET centro = 'La Sastreria BCN' WHERE nombre = 'Mare'");
  await prepararEsquemaHorarios(db);
  await prepararAvisos(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
    fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
  await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, ?, 1)', args: ['Paola', CM, 'sala', 28] });
  await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, ?, 1)', args: ['Albert', CM, 'sala', 40] });
  // Paola: dos turnos de 8 h, uno con 30 min de descanso; otro que cruza la medianoche.
  await F('Paola', 'entrada', '2026-12-02', '10:00'); await F('Paola', 'salida', '2026-12-02', '18:00');
  await F('Paola', 'entrada', '2026-12-03', '10:00'); await F('Paola', 'inicio_descanso', '2026-12-03', '14:00');
  await F('Paola', 'fin_descanso', '2026-12-03', '14:30'); await F('Paola', 'salida', '2026-12-03', '18:00');
  await F('Paola', 'entrada', '2026-12-05', '18:00'); await F('Paola', 'salida', '2026-12-06', '02:00');
  // Albert: un turno abierto (sin salida) y uno del mes anterior, que no cuenta.
  await F('Albert', 'entrada', '2026-11-30', '10:00'); await F('Albert', 'salida', '2026-11-30', '18:00');
  await F('Albert', 'entrada', '2026-12-04', '10:00');
  await H('Paola', '2026-12-02', '10:00', '18:00');
  await H('Paola', '2026-12-05', '18:00', '02:00');
  await H('Paola', '2026-12-09', '10:00', '18:00', 'pendiente');
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Albert', '2026-12-28', '2027-01-03', 'vacaciones')");
});

test('horas del mes: cuenta el horario; un día fichado sin turno no suma solo', async () => {
  const { filas, dias_mes, hasta } = await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: ENERO });
  assert.equal(dias_mes, 31);
  assert.equal(hasta, '2026-12-31');
  const paola = filas.find((f) => f.nombre === 'Paola');
  assert.equal(paola.trabajado_h, 16, 'los turnos del 2 y del 5; el 3 fichó sin turno');
  assert.equal(paola.fichado_h, 23.5, 'lo fichado, con descansos y cruzando la medianoche, para comparar');
  assert.equal(paola.horario_h, 16, 'solo cuenta el horario validado');
  assert.equal(paola.contrato_semanal_h, 28);
  assert.equal(paola.contrato_mes_h, 124, '28 h × 31 días / 7');
  assert.equal(paola.esperado_h, 124);
  assert.equal(paola.diferencia_h, -108);
  const albert = filas.find((f) => f.nombre === 'Albert');
  assert.equal(albert.trabajado_h, 0, 'lo de noviembre no cuenta y el turno abierto no suma');
  assert.equal(albert.turnos_abiertos, 1);
  assert.equal(albert.ausencias_dias, 4, 'del 28 al 31 de diciembre');
  assert.equal(albert.esperado_h, 154.3, 'las vacaciones no cuentan como horas que faltan: 40 × 27 / 7');
  assert.ok(!filas.some((f) => f.nombre === 'Mare'), 'otro centro');
});

test('una baja sin fecha de vuelta cuenta hasta fin de mes', async () => {
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Paola', '2026-12-20', '', 'baja')");
  const { filas } = await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: ENERO });
  const paola = filas.find((f) => f.nombre === 'Paola');
  assert.equal(paola.ausencias_dias, 12, 'del 20 al 31');
  assert.equal(paola.esperado_h, 76, '28 × (31 − 12) / 7');
  await db.execute("DELETE FROM horario_ausencias WHERE empleado = 'Paola' AND tipo = 'baja'");
});

test('el mes en curso se cuenta hasta ayer', async () => {
  const r = await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: msDeMadrid('2026-12-04', '12:00') });
  assert.equal(r.hasta, '2026-12-03');
  assert.equal(r.dias_contados, 3);
  const paola = r.filas.find((f) => f.nombre === 'Paola');
  assert.equal(paola.trabajado_h, 8);
  assert.equal(paola.fichado_h, 15.5);
  assert.equal(paola.esperado_h, 12, '28 × 3 / 7');
  assert.equal(paola.horario_h, 8);
});

test('el Excel para el gestor: separado por punto y coma y con coma decimal', async () => {
  const { aCsv } = await import('../api/_nominas.js');
  const csv = aCsv(await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: ENERO }));
  assert.ok(csv.startsWith('\uFEFF'), 'con BOM para que Excel lea los acentos');
  const lineas = csv.trim().split('\r\n');
  assert.match(lineas[0], /^Persona;Centro;/);
  const paola = lineas.find((l) => l.startsWith('Paola;'));
  assert.match(paola, /;16;-108;/);
  assert.match(csv, /Horas trabajadas: las del horario publicado/, 'el gestor sabe qué son');
  const sinFicha = aCsv({ desde: '2026-12-01', hasta: '2026-12-31', cerrado: true, filas: [{ nombre: 'Nueva', centro: CM,
    contrato_semanal_h: 0, esperado_h: 0, horario_h: 0, trabajado_h: 6, diferencia_h: 6, ausencias_dias: 0, ausencias: [], turnos_abiertos: 0 }] });
  assert.match(sinFicha, /Nueva;Corte de Manga;;0;0;6;;0;;0/, 'sin contrato no hay diferencia que dar');
});

test('horas de un rango (la semana del resumen de los lunes)', async () => {
  const r = await horasDeRango(db, { desde: msDeMadrid('2026-11-30', '00:00'), hasta: msDeMadrid('2026-12-07', '00:00'), centro: CM, ahora: ENERO });
  assert.equal(r.get('paola').trabajadoMin, 16 * 60, 'las claves van por nombre en minúsculas');
  assert.equal(r.get('albert').trabajadoMin, 8 * 60);
});

test('resumen de los lunes: horas de cada uno frente a su contrato', async () => {
  const lineas = await lineasSemana(db, { desde: msDeMadrid('2026-11-30', '00:00'), hasta: msDeMadrid('2026-12-07', '00:00'), centro: CM, ahora: ENERO });
  assert.deepEqual(lineas, [
    'Albert: 8 h de 40 (-32 h) · 1 sin cerrar',
    'Paola: 16 h de 28 (-12 h)',
  ]);
});

test('a partir del día 25 avisa una vez de quién se va del contrato este mes', async () => {
  const avisos = [];
  const deps = { enviarPush: async (_db, a, c) => { avisos.push({ a, ...c }); return { enviados: 1 }; }, avisarTelegram: async () => {} };
  assert.equal((await revisarNominas(db, msDeMadrid('2026-12-24', '12:00'), deps)).avisado, false, 'antes del 25 no');
  const r = await revisarNominas(db, msDeMadrid('2026-12-25', '10:30'), deps);
  assert.equal(r.avisado, true);
  assert.deepEqual(avisos[0].a, [GERENCIA]);
  assert.match(avisos[0].cuerpo, /Paola/);
  assert.equal(avisos[0].url, '/nominas.html');
  const otra = await revisarNominas(db, msDeMadrid('2026-12-26', '10:30'), deps);
  assert.equal(otra.avisado, false, 'una vez al mes');
});

test('solo gerencia ve las horas para nóminas, y puede bajarlas para el gestor', async () => {
  process.env.AUTH_SECRET = 'auth-de-prueba'; process.env.ADMIN_PASSWORD = 'adm'; process.env.ENCARGADO_PASSWORD = 'enc';
  const { atenderModulo } = await import('../api/_horarios-modulos.js');
  const { emitirSesionResponsable } = await import('../api/_tareas-lib.js');
  const llamar = async (headers, extra = {}) => {
    const res = respuesta();
    await atenderModulo(db, peticion({ query: { modulo: 'nominas', mes: '2026-12', centro: CM, ...extra }, headers }), res, { ahora: () => ENERO });
    return res;
  };
  assert.equal((await llamar({})).statusCode, 403);
  // El encargado, solo lo previsto y lo trabajado (tests/horas-mes-encargado.test.mjs): ni contratos ni el CSV.
  const encargado = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
  assert.ok((await llamar(encargado)).body.filas.every((f) => !Object.keys(f).some((k) => /contrato|esperado|diferencia/.test(k))));
  assert.equal((await llamar(encargado, { formato: 'csv' })).statusCode, 403);
  const gerencia = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
  const ok = await llamar(gerencia);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.filas.find((f) => f.nombre === 'Paola').trabajado_h, 16);
  const csv = await llamar(gerencia, { formato: 'csv' });
  assert.equal(csv.statusCode, 200);
  assert.match(csv.headers['Content-Type'], /text\/csv/);
  assert.match(csv.headers['Content-Disposition'], /horas-2026-12/);
});

test('los días de compensación restan su jornada (contrato ÷ 5); las vacaciones, días naturales', async () => {
  // Coran, 9 dic 2026: Jacko (40 h) con dos días de compensación salía por debajo de sus horas.
  const albert = async () => (await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: ENERO })).filas.find((f) => f.nombre === 'Albert');
  const antes = (await albert()).esperado_h;
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Albert', '2026-12-25', '2026-12-25', 'compensacion'), ('Albert', '2026-12-27', '2026-12-27', 'compensacion')");
  assert.equal(Math.round((antes - (await albert()).esperado_h) * 10) / 10, 16, 'dos jornadas de 8 h');
  await db.execute("DELETE FROM horario_ausencias WHERE empleado = 'Albert' AND tipo = 'compensacion'");
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Albert', '2026-12-26', '2026-12-27', 'vacaciones')");
  assert.equal(Math.round((antes - (await albert()).esperado_h) * 10) / 10, 11.4, '40 × 2 / 7');
  await db.execute("DELETE FROM horario_ausencias WHERE empleado = 'Albert' AND desde = '2026-12-26'");
});
