// Bolsa de horas de festivos: cada festivo trabajado suma las horas del turno; las compensaciones restan.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { cargarFestivosOficiales, festivosDelCentro, bolsaDe, bolsasDelCentro, prepararBolsa } = await import('../api/_festivos.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const MDR = 'La Sastreria MDR';
const AHORA = msDeMadrid('2026-12-29', '12:00');
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const JECKO = { 'x-sesion-empleado': emitirSesionEmpleado('Jecko', 'h1') };
const llamar = async (headers, { method = 'GET', query = {}, body = {} } = {}, modulo = 'festivos') => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo, ...query }, body, headers }), res, { ahora: () => AHORA });
  return res;
};
const F = (emp, centro, tipo, fecha, hora) => db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
  args: [emp, tipo, fecha, hora, msDeMadrid(fecha, hora), centro],
});

before(async () => {
  await crearEmpleados(db, [['Jecko', 'h1'], ['Mare', 'h2']]);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre = 'Mare'", args: [MDR] });
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, ?, 1)', args: ['Jecko', CM, 'cocina', 40] });
  // Un festivo que ya tenía apuntado gerencia, sin local: se respeta su nombre y su modo.
  await db.execute("INSERT INTO horario_festivos (fecha, nombre, modo) VALUES ('2026-12-25', 'Navidad', 'normal')");
  await prepararBolsa(db);
  await cargarFestivosOficiales(db);

  await F('Jecko', CM, 'entrada', '2026-10-12', '10:00'); await F('Jecko', CM, 'salida', '2026-10-12', '18:00'); // antes del inicio
  await F('Jecko', CM, 'entrada', '2026-12-08', '18:00'); await F('Jecko', CM, 'salida', '2026-12-09', '02:00'); // festivo de noche: el turno entero
  await F('Jecko', CM, 'entrada', '2026-12-24', '20:00'); await F('Jecko', CM, 'salida', '2026-12-25', '03:00'); // empieza la víspera: no cuenta
  await F('Jecko', CM, 'entrada', '2026-12-25', '10:00'); await F('Jecko', CM, 'salida', '2026-12-25', '14:00');
  await F('Jecko', CM, 'entrada', '2026-12-26', '10:00'); await F('Jecko', CM, 'inicio_descanso', '2026-12-26', '14:00');
  await F('Jecko', CM, 'fin_descanso', '2026-12-26', '14:30'); await F('Jecko', CM, 'salida', '2026-12-26', '18:00');
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Jecko', '2026-12-28', '2026-12-28', 'compensacion')");
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo, horas_dia) VALUES ('Jecko', '2027-01-04', '2027-01-05', 'compensacion', 6)");

  await F('Mare', MDR, 'entrada', '2026-05-25', '10:00'); await F('Mare', MDR, 'salida', '2026-05-25', '18:00'); // festivo de Barcelona
  await F('Mare', MDR, 'entrada', '2026-05-15', '10:00'); await F('Mare', MDR, 'salida', '2026-05-15', '14:00'); // San Isidro
});

test('cada local tiene sus festivos oficiales; lo que ya estaba apuntado se respeta', async () => {
  const cm = await festivosDelCentro(db, CM, '2026-01-01', '2027-12-31');
  const mdr = await festivosDelCentro(db, MDR, '2026-01-01', '2027-12-31');
  assert.ok(cm.some((f) => f.fecha === '2026-09-24') && !mdr.some((f) => f.fecha === '2026-09-24'), 'la Mercè, solo Barcelona');
  assert.ok(mdr.some((f) => f.fecha === '2026-05-15') && !cm.some((f) => f.fecha === '2026-05-15'), 'San Isidro, solo Madrid');
  assert.ok(cm.some((f) => f.fecha === '2026-12-08') && mdr.some((f) => f.fecha === '2026-12-08'), 'la Inmaculada, los dos');
  assert.equal(cm.length, 14 + 14, '14 en 2026 y 14 en 2027 (con los dos locales)');
  const navidad = (await db.execute("SELECT nombre, modo, centros FROM horario_festivos WHERE fecha = '2026-12-25'")).rows[0];
  assert.deepEqual([navidad.nombre, navidad.modo, navidad.centros], ['Navidad', 'normal', '']);
  const antes = (await db.execute('SELECT COUNT(*) AS n FROM horario_festivos')).rows[0].n;
  await cargarFestivosOficiales(db);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM horario_festivos')).rows[0].n, antes, 'cargar dos veces no duplica');
});

test('la bolsa de Jecko: saldo de partida, festivos trabajados (turno entero), compensaciones y movimientos a mano', async () => {
  const r0 = await llamar(ADMIN, { method: 'PUT', query: { accion: 'inicio' }, body: { empleado: 'Jecko', inicio: '2026-11-03', saldo_inicial_h: 96, nota: '12 días pendientes' } });
  assert.equal(r0.statusCode, 200);
  const r1 = await llamar(ADMIN, { method: 'POST', query: { accion: 'movimiento' }, body: { empleado: 'Jecko', fecha: '2026-12-27', horas: -3, tipo: 'parcial', nota: 'salió 3 h antes' } });
  assert.equal(r1.statusCode, 201);
  await llamar(ADMIN, { method: 'POST', query: { accion: 'movimiento' }, body: { empleado: 'Jecko', fecha: '2026-12-27', horas: 2, tipo: 'ajuste', nota: 'corrección' } });

  const b = await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA });
  const resumen = b.movimientos.map((m) => [m.fecha, m.tipo, m.horas]);
  assert.deepEqual(resumen, [
    ['2026-11-03', 'inicial', 96],
    ['2026-12-08', 'festivo', 8],
    ['2026-12-25', 'festivo', 4],
    ['2026-12-26', 'festivo', 7.5],
    ['2026-12-27', 'parcial', -3],
    ['2026-12-27', 'ajuste', 2],
    ['2026-12-28', 'compensacion', -8],
    ['2027-01-04', 'compensacion', -6],
    ['2027-01-05', 'compensacion', -6],
  ]);
  assert.equal(b.saldo_h, 106.5, 'hasta hoy');
  assert.equal(b.planificado_h, 12);
  assert.equal(b.saldo_tras_planificado_h, 94.5);
  assert.equal(b.movimientos.find((m) => m.fecha === '2027-01-04').planificado, true);
});

test('en Madrid cuentan los festivos de Madrid, no los de Barcelona', async () => {
  const b = await bolsaDe(db, { nombre: 'Mare', ahora: AHORA });
  assert.deepEqual(b.movimientos.map((m) => [m.fecha, m.horas]), [['2026-05-15', 4]]);
});

test('al apuntar una compensación que no le llega con su saldo, se avisa', async () => {
  const r = await llamar(ADMIN, { method: 'POST', query: { que: 'ausencia' }, body: { empleado: 'Jecko', desde: '2027-02-01', hasta: '2027-02-21', tipo: 'compensacion' } }, 'gestion'); // 3 semanas = 15 días
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.avisos.some((a) => /no le llega/i.test(a)), JSON.stringify(r.body.avisos));
});

test('quién ve y quién toca la bolsa', async () => {
  assert.equal((await llamar(ENC, { query: { centro: CM } })).statusCode, 200, 'el encargado ve la lista');
  assert.equal((await llamar(ENC, { method: 'POST', query: { accion: 'movimiento' }, body: { empleado: 'Jecko', fecha: '2026-12-27', horas: 1, tipo: 'ajuste' } })).statusCode, 403);
  assert.equal((await llamar(JECKO, { query: { nombre: 'Mare' } })).statusCode, 403, 'cada uno, la suya');
  const suya = await llamar(JECKO, { query: { nombre: 'Jecko' } });
  assert.equal(suya.statusCode, 200);
  assert.equal(suya.body.saldo_h, 106.5);
  const mis = await llamar(JECKO, { query: { mes: '2026-12' } }, 'mis-horas');
  assert.equal(mis.body.bolsa.saldo_h, 106.5, '«Mis horas» enseña su bolsa');
});

test('las bolsas de un local se leen de una vez: mismo resultado que persona a persona y menos de 40 consultas para 10', async () => {
  const b = baseDePrueba();
  const gente = Array.from({ length: 10 }, (_, i) => `P${i}`);
  await crearEmpleados(b, gente.map((n) => [n, 'h']));
  await initSchema(b);
  await prepararEsquemaHorarios(b, { forzar: true });
  await b.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  await prepararBolsa(b);
  await cargarFestivosOficiales(b);
  for (const [i, n] of gente.entries()) {
    await b.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, ?, 1)', args: [n, CM, 'sala', 20 + i * 2] });
    for (const [t, f, h] of [['entrada', '2026-12-08', '18:00'], ['salida', '2026-12-09', '01:00'], ['entrada', '2026-12-25', '10:00'], ['inicio_descanso', '2026-12-25', '12:00'], ['fin_descanso', '2026-12-25', '12:30'], ['salida', '2026-12-25', `1${i % 8}:00`], ['entrada', '2026-12-26', '10:00']]) {
      await b.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)', args: [n, t, f, h, msDeMadrid(f, h), CM] });
    }
    await b.execute({ sql: "INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES (?, '2026-12-14', '2026-12-18', 'compensacion')", args: [n] });
    await b.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, '2026-12-14', '10:00', '19:00', 'x', 'validado', 1)", args: [n, CM] });
    await b.execute({ sql: "INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, nota, creado_en) VALUES (?, '2026-12-20', ?, 'ajuste', 'x', 1)", args: [n, i] });
    await b.execute({ sql: "INSERT INTO festivos_declaraciones (empleado, fecha, tipo, horas, estado, creado_en) VALUES (?, '2025-12-26', 'trabajado', 5, 'pendiente', 1)", args: [n] });
  }
  const sueltas = [];
  for (const n of gente) {
    const x = await bolsaDe(b, { nombre: n, ahora: AHORA });
    sueltas.push([n, x.saldo_h, x.saldo_tras_planificado_h, x.generado_h, x.consumido_h]);
  }
  let consultas = 0;
  const contar = (f) => (...a) => { consultas++; return f.apply(b, a); };
  const contada = { execute: contar(b.execute), batch: contar(b.batch) };
  const lote = await bolsasDelCentro(contada, CM, AHORA);
  assert.deepEqual(lote.personas.map((x) => [x.nombre, x.saldo_h, x.saldo_tras_planificado_h, x.generado_h, x.consumido_h]), sueltas);
  assert.ok(consultas < 40, `${consultas} consultas`);
});

test('un festivo de antes de diciembre suma las horas del horario, no los minutos fichados', async () => {
  const b = baseDePrueba();
  await crearEmpleados(b, [['Ana', 'h']]);
  await initSchema(b);
  await prepararEsquemaHorarios(b, { forzar: true });
  await b.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  await prepararBolsa(b);
  await cargarFestivosOficiales(b);
  const ficha = async (f, e, f2, s) => { for (const [t, d, h] of [['entrada', f, e], ['salida', f2, s]]) await b.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)', args: ['Ana', t, d, h, msDeMadrid(d, h), CM] }); };
  const turno = (f, e, s) => b.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Ana', ?, ?, ?, ?, 'x', 'validado', 1)", args: [CM, f, e, s] });
  await turno('2026-09-11', '16:00', '00:00'); await ficha('2026-09-11', '15:52', '2026-09-12', '00:19');   // 8 h de horario, 8 h 27 fichadas
  await turno('2026-09-24', '10:00', '15:00');                                                                 // con turno pero no fue
  await ficha('2026-10-12', '10:00', '2026-10-12', '14:15');                                                   // sin horario en la app ese día
  const x = await bolsaDe(b, { nombre: 'Ana', ahora: AHORA });
  assert.deepEqual(x.movimientos.filter((m) => m.tipo === 'festivo').map((m) => [m.fecha, m.horas, m.detalle]), [
    ['2026-09-11', 8, 'Diada: 16:00–00:00'], ['2026-10-12', 4.25, 'Fiesta Nacional: 10:00–14:15']]);
  assert.match(x.movimientos.find((m) => m.tipo === 'aviso').detalle, /no hay horario en la app/);
});
