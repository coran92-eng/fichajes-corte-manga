// Cuadrante de la semana con el estilo del Excel: por día, una fila por persona,
// tramos por puesto (sala/cocina/extra), libres, bajas y vacaciones, y total de horas.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.TURSO_DATABASE_URL = 'file:' + join(mkdtempSync(join(tmpdir(), 'cuadrante-')), 'c.db');
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');

const db = createClient({ url: process.env.TURSO_DATABASE_URL });
const CM = 'Corte de Manga';
const OTRO = 'La Sastreria BCN';
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const PAOLA = { 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') };
const MARE = { 'x-sesion-empleado': emitirSesionEmpleado('Mare', 'h9') };
const LUNES = '2026-12-07';
const llamar = async (headers, query) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ query: { modulo: 'cuadrante', ...query }, headers }), res, {});
  return res;
};
const H = (emp, fecha, e, s, extra = {}) => db.execute({
  sql: `INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en, rol_primera, hora_cambio, rol_segunda, hora_descanso)
        VALUES (?, ?, ?, ?, ?, '2026-W50', ?, 1, ?, ?, ?, ?)`,
  args: [emp, extra.centro || CM, fecha, e, s, extra.estado || 'pendiente', extra.rol || 'sala', extra.cambio || '', extra.rol2 || '', extra.descanso || ''],
});

before(async () => {
  await crearEmpleados(db, [['Albert', 'h0'], ['Paola', 'h1'], ['Victor', 'h2'], ['Noelia', 'h3'], ['Jacko', 'h4'], ['Mare', 'h9']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre <> 'Mare'", args: [CM] });
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre = 'Mare'", args: [OTRO] });
  // El equipo del local, en el orden en que se dio de alta (el del Excel).
  for (const [n, a] of [['Albert', 'sala'], ['Paola', 'sala'], ['Victor', 'sala,cocina'], ['Noelia', 'sala'], ['Jacko', 'cocina']]) {
    await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES (?, ?, ?, 40)', args: [n, CM, a] });
  }
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, baja) VALUES ('Antiguo', ?, 'sala', 40, '2026-11-30')", args: [CM] });
  await H('Albert', '2026-12-07', '09:00', '17:00', { descanso: '13:00' });
  await H('Victor', '2026-12-07', '15:00', '22:30', { cambio: '17:00', rol2: 'cocina' });
  await H('Paola', '2026-12-07', '17:00', '23:00');
  await H('Jacko', '2026-12-07', '10:00', '18:00', { rol: 'cocina' });
  await H('Bruno', '2026-12-07', '19:00', '00:00', { rol: 'extra' });        // extra: solo sale el día que trabaja
  await H('Albert', '2026-12-08', '08:00', '16:00', { estado: 'rechazado' }); // rechazado: no cuenta
  await H('Paola', '2026-12-09', '20:00', '04:30');                          // pasa de las 4: se corta en el cuadrante
  await H('Mare', '2026-12-07', '10:00', '18:00', { centro: OTRO });          // otro local
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Noelia', '2026-12-01', '', 'baja')");
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Jacko', '2026-12-08', '2026-12-09', 'vacaciones')");
});

test('el cuadrante de un día: equipo en su orden, extras solo si trabajan, libres, baja y vacaciones', async () => {
  const r = await llamar(ENC, { centro: CM, lunes: LUNES });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.dias.length, 7);
  const lun = r.body.dias[0];
  assert.equal(lun.fecha, '2026-12-07');
  assert.deepEqual(lun.filas.map((f) => [f.empleado, f.tipo]), [
    ['Albert', 'turno'], ['Paola', 'turno'], ['Victor', 'turno'], ['Noelia', 'ausencia'], ['Jacko', 'turno'], ['Bruno', 'turno'],
  ]);
  const fila = (dia, n) => dia.filas.find((f) => f.empleado === n);
  assert.deepEqual(fila(lun, 'Victor').tramos, [{ desde: '15:00', hasta: '17:00', rol: 'sala' }, { desde: '17:00', hasta: '22:30', rol: 'cocina' }]);
  assert.equal(fila(lun, 'Victor').horas, 7.5);
  assert.equal(fila(lun, 'Albert').descanso, '13:00');
  assert.equal(fila(lun, 'Albert').horas, 8, 'el descanso cuenta, como en el Excel');
  assert.equal(fila(lun, 'Bruno').tramos[0].rol, 'extra');
  assert.equal(fila(lun, 'Bruno').horas, 5, 'cruza la medianoche');
  assert.equal(fila(lun, 'Noelia').ausencia, 'baja');
  assert.ok(fila(lun, 'Paola').pendiente, 'marca lo que está sin validar');
  const mar = r.body.dias[1];
  assert.equal(fila(mar, 'Albert').tipo, 'libre', 'el turno rechazado no sale');
  assert.equal(fila(mar, 'Jacko').ausencia, 'vacaciones');
  assert.ok(!fila(mar, 'Bruno'), 'el extra no sale los días que no trabaja');
  assert.ok(!mar.filas.some((f) => f.empleado === 'Antiguo'), 'quien ya no está no sale');
  assert.ok(!r.body.dias.flatMap((d) => d.filas).some((f) => f.empleado === 'Mare'), 'otro local no sale');
  const mie = r.body.dias[2];
  assert.deepEqual(fila(mie, 'Paola').tramos, [{ desde: '20:00', hasta: '04:30', rol: 'sala' }]);
  assert.equal(r.body.publicado, false);
  assert.ok(r.body.pendientes > 0);
});

test('el equipo no ve la propuesta: solo cuando está publicada, y solo su local', async () => {
  assert.equal((await llamar({}, { centro: CM, lunes: LUNES })).statusCode, 401);
  const antes = await llamar(PAOLA, { centro: CM, lunes: LUNES });
  assert.equal(antes.statusCode, 404);
  assert.match(antes.body.error, /publicad/);
  await db.execute("UPDATE horarios SET estado = 'validado' WHERE estado = 'pendiente'");
  const despues = await llamar(PAOLA, { centro: CM, lunes: LUNES });
  assert.equal(despues.statusCode, 200, JSON.stringify(despues.body));
  assert.equal(despues.body.publicado, true);
  assert.equal((await llamar(MARE, { centro: CM, lunes: LUNES })).statusCode, 403, 'otro local no');
});

test('pide un lunes válido', async () => {
  assert.equal((await llamar(ENC, { centro: CM, lunes: '2026-12-08' })).statusCode, 400);
  assert.equal((await llamar(ENC, { centro: CM, lunes: 'x' })).statusCode, 400);
});

test('los turnos para extras salen como filas: «EXTRA 1», «EXTRA 2»… o el nombre de quien lo cubre', async () => {
  const hueco = (fecha, area, inicio, fin, quien = '', centro = CM) => db.execute({
    sql: 'INSERT INTO horario_huecos (centro, lunes, fecha, area, inicio, fin, quien) VALUES (?, ?, ?, ?, ?, ?, ?)',
    args: [centro, LUNES, fecha, area, inicio, fin, quien],
  });
  await hueco('2026-12-10', 'cocina', '18:00', '23:00');
  await hueco('2026-12-10', 'sala', '20:00', '00:00', 'Liam');
  await hueco('2026-12-10', 'sala', '19:00', '23:00');
  await hueco('2026-12-07', 'sala', '19:00', '00:00', 'Bruno');            // Bruno ya tiene su turno ese día
  await hueco('2026-12-10', 'sala', '10:00', '14:00', '', OTRO);           // otro local
  const r = await llamar(ENC, { centro: CM, lunes: LUNES });
  const jue = r.body.dias[3];
  const extras = jue.filas.filter((f) => f.hueco);
  assert.deepEqual(extras.map((f) => [f.empleado, f.area, f.tramos[0].desde, f.tramos[0].hasta, f.horas, f.por_cubrir]), [
    ['EXTRA 1', 'sala', '19:00', '23:00', 4, true],
    ['Liam', 'sala', '20:00', '00:00', 4, false],
    ['EXTRA 2', 'cocina', '18:00', '23:00', 5, true],
  ]);
  assert.ok(extras.every((f) => f.tipo === 'turno' && f.tramos[0].rol === 'extra'));
  assert.ok(jue.filas.findIndex((f) => f.hueco) > jue.filas.findIndex((f) => f.empleado === 'Jacko'), 'van detrás del equipo');
  assert.equal(r.body.dias[0].filas.filter((f) => f.empleado === 'Bruno').length, 1, 'sin duplicar a quien ya tiene turno');
  assert.ok(!r.body.dias.flatMap((d) => d.filas).some((f) => f.hueco && f.tramos[0].desde === '10:00'), 'otro local no sale');
});

const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };

test('gerencia ve las peticiones de la semana: cuáles se han cumplido y cuáles no', async () => {
  const pide = (empleado, fecha, tipo) => db.execute({
    sql: 'INSERT INTO horario_peticiones (centro, lunes, empleado, fecha, tipo, area, creado_en) VALUES (?, ?, ?, ?, ?, ?, 1)',
    args: [CM, LUNES, empleado, fecha, tipo, tipo === 'libre' ? 'sala' : ''],
  });
  await pide('Paola', '2026-12-07', 'libre');     // trabaja 17-23: no cumplida
  await pide('Albert', '2026-12-08', 'libre');    // su turno está rechazado: libra, cumplida
  await pide('Victor', '2026-12-07', 'tarde');    // entra a las 15:00 (la tarde es desde las 15:30): no
  await pide('Albert', '2026-12-07', 'manana');   // 9-17: acaba antes de las 19:00, cumplida
  await pide('Jacko', '2026-12-08', 'manana');    // de vacaciones ese día
  await pide('Paola', '2026-12-10', 'tarde');     // ese día libra
  const r = await llamar(ADMIN, { centro: CM, lunes: LUNES });
  assert.equal(r.statusCode, 200);
  const p = Object.fromEntries(r.body.peticiones.map((x) => [`${x.empleado} ${x.fecha} ${x.tipo}`, x]));
  assert.equal(p['Paola 2026-12-07 libre'].estado, 'no_cumplida');
  assert.equal(p['Paola 2026-12-07 libre'].tiene, '17:00–23:00');
  assert.equal(p['Albert 2026-12-08 libre'].estado, 'cumplida');
  assert.equal(p['Victor 2026-12-07 tarde'].estado, 'no_cumplida');
  assert.equal(p['Victor 2026-12-07 tarde'].tiene, '15:00–22:30');
  assert.equal(p['Albert 2026-12-07 manana'].estado, 'cumplida');
  assert.equal(p['Jacko 2026-12-08 manana'].estado, 'ausente');
  assert.equal(p['Paola 2026-12-10 tarde'].estado, 'libra');
  assert.equal(r.body.peticiones[0].estado, 'no_cumplida', 'las no cumplidas, primero');
  // Solo gerencia: el encargado y el equipo no las reciben.
  assert.equal((await llamar(ENC, { centro: CM, lunes: LUNES })).body.peticiones, undefined);
});

test('una semana publicada sigue a la vista aunque se retoque un turno: ese día sale «en revisión»', async () => {
  await db.execute("UPDATE horarios SET estado = 'validado' WHERE estado <> 'rechazado'");
  await db.execute("UPDATE horarios SET estado = 'pendiente' WHERE empleado = 'Albert' AND fecha = '2026-12-07'");
  const eq = await llamar(PAOLA, { centro: CM, lunes: LUNES });
  assert.equal(eq.statusCode, 200, 'no desaparece la semana');
  const lun = eq.body.dias[0];
  const albert = lun.filas.find((f) => f.empleado === 'Albert');
  assert.equal(albert.tipo, 'revision');
  assert.deepEqual(albert.tramos, [], 'sin enseñar el cambio aún sin validar');
  assert.equal(lun.filas.find((f) => f.empleado === 'Paola').tipo, 'turno');
  const ger = await llamar(ADMIN, { centro: CM, lunes: LUNES });
  assert.equal(ger.body.publicado, true);
  assert.equal(ger.body.pendientes, 1, 'gerencia ve que hay un cambio por validar');
  assert.equal(ger.body.dias[0].filas.find((f) => f.empleado === 'Albert').tipo, 'turno');
});

test('el cuadrante en PDF lo genera el servidor (en el móvil, imprimir desde la app no siempre funciona)', async () => {
  const r = await llamar(ADMIN, { centro: CM, lunes: LUNES, formato: 'pdf' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['Content-Type'], 'application/pdf');
  assert.match(r.headers['Content-Disposition'], /Cuadrante Corte de Manga 2026-12-07\.pdf/);
  assert.ok(Buffer.isBuffer(r.body) && r.body.subarray(0, 5).toString() === '%PDF-', 'es un PDF');
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(r.body);
  assert.equal(doc.getPageCount(), 1, 'la semana en una hoja');
  const [w, h] = [doc.getPage(0).getWidth(), doc.getPage(0).getHeight()];
  assert.ok(w > h, 'apaisado');
  // El equipo, con las mismas reglas que en pantalla: de otro local no.
  assert.equal((await llamar(MARE, { centro: CM, lunes: LUNES, formato: 'pdf' })).statusCode, 403);
  // Un nombre con letras que la fuente del PDF no tiene no lo rompe.
  await H('Łukasz 🎉', '2026-12-13', '10:00', '18:00', { estado: 'validado' });
  assert.equal((await llamar(ADMIN, { centro: CM, lunes: LUNES, formato: 'pdf' })).statusCode, 200);
});
