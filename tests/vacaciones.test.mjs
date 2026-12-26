// Vacaciones con saldo: lo que toca, lo cogido, lo que queda y quién coincide.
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
const { saldosDelAnio } = await import('../api/_vacaciones.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const HOY = msDeMadrid('2027-01-10', '12:00');
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const llamar = async (headers, { method = 'GET', query = {}, body = {} } = {}, modulo = 'vacaciones') => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo, ...query }, body, headers }), res, { ahora: () => HOY });
  return res;
};

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  for (const [f, n] of [['2026-12-25', 'Navidad'], ['2027-01-01', 'Año Nuevo'], ['2027-01-06', 'Reyes'], ['2027-04-02', 'Viernes Santo']]) {
    await db.execute({ sql: 'INSERT INTO horario_festivos (fecha, nombre) VALUES (?, ?)', args: [f, n] });
  }
  await db.execute({ sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES ('Paola', 'entrada', '2027-01-06', '10:00:00', ?, ?)", args: [msDeMadrid('2027-01-06', '10:00'), CM] });
  await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Paola', ?, '2027-04-02', '10:00', '18:00', 'x', 'validado', 1)", args: [CM] });
  const A = (emp, desde, hasta, tipo) => db.execute({ sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES (?, ?, ?, ?)', args: [emp, desde, hasta, tipo] });
  await A('Paola', '2027-01-04', '2027-01-17', 'vacaciones'); // dos semanas de lunes a domingo
  await A('Paola', '2027-02-01', '2027-02-02', 'vacaciones'); // dos días sueltos
  await A('Paola', '2027-03-01', '2027-03-01', 'compensacion');
  await A('Albert', '2027-01-11', '2027-01-12', 'vacaciones'); // coincide con Paola
  await A('Albert', '2026-12-28', '', 'baja');                 // sin fecha de vuelta: no son vacaciones
});

test('saldo de vacaciones: lo que toca, cogido, planificado, lo que queda, semanas y sueltos', async () => {
  await llamar(ADMIN, { method: 'PUT', query: { accion: 'saldo' }, body: { empleado: 'Paola', anio: 2027, vacaciones_dias: 30 } });
  const r = await saldosDelAnio(db, { anio: 2027, centro: CM, ahora: HOY });
  const p = r.personas.find((x) => x.nombre === 'Paola');
  assert.deepEqual(p.vacaciones, { tocan: 30, cogidas: 7, planificadas: 9, quedan: 14, semanas_completas: 2, sueltos: 2, arrastre: 0 });
  const a = r.personas.find((x) => x.nombre === 'Albert');
  assert.equal(a.vacaciones.tocan, 30, 'sin saldo guardado, 30 días naturales');
  assert.equal(a.vacaciones.cogidas + a.vacaciones.planificadas, 0, 'sigue de baja: la baja no cuenta como vacaciones y le devuelve los días que pisa');
});

test('los festivos trabajados no se cuentan por días: aquí solo salen los festivos del año', async () => {
  const r = await saldosDelAnio(db, { anio: 2027, centro: CM, ahora: HOY });
  assert.ok(r.personas.every((p) => p.festivos === undefined));
  assert.deepEqual(r.festivos.map((f) => f.fecha), ['2027-01-01', '2027-01-06', '2027-04-02'], 'solo los de ese año');
});

test('avisa de los días en que coinciden dos compañeros de vacaciones', async () => {
  const r = await saldosDelAnio(db, { anio: 2027, centro: CM, ahora: HOY });
  assert.deepEqual(r.coincidencias, [{ desde: '2027-01-11', hasta: '2027-01-12', personas: ['Albert', 'Paola'] }]);
});

test('al apuntar unas vacaciones que coinciden con otro, se dice con quién y hay que confirmarlo', async () => {
  const apunta = (mas) => llamar(ADMIN, { method: 'POST', query: { que: 'ausencia' }, body: { empleado: 'Albert', desde: '2027-02-01', hasta: '2027-02-07', tipo: 'vacaciones', ...mas } }, 'gestion');
  const suyas = async () => Number((await db.execute("SELECT COUNT(*) AS n FROM horario_ausencias WHERE empleado = 'Albert' AND desde = '2027-02-01'")).rows[0].n);
  const antes = await apunta();
  assert.equal(antes.statusCode, 409);
  assert.equal(antes.body.requiere_confirmacion, true);
  assert.match(antes.body.avisos.join(' '), /Paola.*1 feb/);
  assert.equal(await suyas(), 0, 'sin confirmar no se apunta nada');
  const baja = await llamar(ADMIN, { method: 'POST', query: { que: 'ausencia' }, body: { empleado: 'Paola', desde: '2027-01-11', hasta: '2027-01-12', tipo: 'baja' } }, 'gestion');
  assert.equal(baja.statusCode, 200, 'una baja no se elige: no hay que confirmarla');
  await db.execute("DELETE FROM horario_ausencias WHERE empleado = 'Paola' AND tipo = 'baja'");
  const r = await apunta({ confirmar: true });
  assert.equal(r.statusCode, 200);
  assert.equal(await suyas(), 1);
  assert.ok(r.body.avisos.some((x) => /Paola/.test(x) && /1 feb/.test(x)), JSON.stringify(r.body));
  const mal = await llamar(ADMIN, { method: 'POST', query: { que: 'ausencia' }, body: { empleado: 'Albert', desde: '2027-03-10', hasta: '2027-03-01', tipo: 'vacaciones' } }, 'gestion');
  assert.equal(mal.statusCode, 400, '«hasta» antes que «desde»');
});

test('ver el saldo: encargado y gerencia; cambiarlo, solo gerencia; cada persona ve el suyo en «Mis horas»', async () => {
  assert.equal((await llamar(ENC, { query: { anio: '2027', centro: CM } })).statusCode, 200);
  assert.equal((await llamar({ 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') }, { query: { anio: '2027', centro: CM } })).statusCode, 403);
  const cambiar = await llamar(ENC, { method: 'PUT', query: { accion: 'saldo' }, body: { empleado: 'Paola', anio: 2027, vacaciones_dias: 40 } });
  assert.equal(cambiar.statusCode, 403);
  const mis = await llamar({ 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') }, { query: { mes: '2027-01' } }, 'mis-horas');
  assert.equal(mis.statusCode, 200, JSON.stringify(mis.body));
  assert.equal(mis.body.saldo.vacaciones.quedan, 14);
});
