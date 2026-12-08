// Registro de jornada: correcciones en hora de Madrid, reparación de las antiguas y PDF por persona.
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
const { resolverSolicitud } = await import('../api/solicitudes.js');
const { registroDeJornada, pdfRegistro, repararHorasCorregidas, prepararRegistro } = await import('../api/_registro.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const F = (emp, tipo, fecha, hora, extra = {}) => db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, corregido) VALUES (?, ?, ?, ?, ?, ?, ?)',
  args: [emp, tipo, fecha, hora, extra.ts ?? msDeMadrid(fecha, hora), CM, extra.corregido ?? 0],
});
const solicitud = async (campos) => {
  const r = await db.execute({
    sql: `INSERT INTO solicitudes (empleado, centro, tipo_solicitud, fichaje_id, tipo_fichaje, fecha, hora_original,
          hora_propuesta, motivo, estado, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?)`,
    args: [campos.empleado, CM, campos.tipo_solicitud, campos.fichaje_id ?? null, campos.tipo_fichaje, campos.fecha,
      campos.hora_original ?? '', campos.hora_propuesta ?? '', 'olvidé fichar', 1],
  });
  return Number(r.lastInsertRowid);
};

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '',
    corregido INTEGER NOT NULL DEFAULT 0, motivo TEXT NOT NULL DEFAULT '', device_id TEXT NOT NULL DEFAULT '')`);
  await db.execute(`CREATE TABLE IF NOT EXISTS solicitudes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL,
    centro TEXT NOT NULL DEFAULT '', tipo_solicitud TEXT NOT NULL, fichaje_id INTEGER, tipo_fichaje TEXT NOT NULL,
    fecha TEXT NOT NULL, hora_original TEXT NOT NULL DEFAULT '', hora_propuesta TEXT NOT NULL DEFAULT '',
    motivo TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'pendiente', nota_admin TEXT NOT NULL DEFAULT '',
    creado_en INTEGER NOT NULL, resuelto_en INTEGER)`);
  await prepararRegistro(db);
  await F('Paola', 'entrada', '2026-12-02', '10:00:00');
  await F('Paola', 'inicio_descanso', '2026-12-02', '14:00:00');
  await F('Paola', 'fin_descanso', '2026-12-02', '14:30:00');
  await F('Paola', 'entrada', '2026-12-05', '18:00:00');
  await F('Paola', 'salida', '2026-12-06', '02:00:00');
});

test('al aprobar una corrección, la hora es la de Madrid y queda quién la aprobó', async () => {
  const id = await solicitud({ empleado: 'Paola', tipo_solicitud: 'crear', tipo_fichaje: 'salida', fecha: '2026-12-02', hora_propuesta: '18:00' });
  const r = await resolverSolicitud(db, id, 'aprobada', '', 'ADMIN');
  assert.equal(r.ok, true);
  const f = (await db.execute("SELECT * FROM fichajes WHERE empleado = 'Paola' AND tipo = 'salida' AND fecha = '2026-12-02'")).rows[0];
  assert.equal(Number(f.timestamp), msDeMadrid('2026-12-02', '18:00'), 'las 18:00 de Madrid, no las 18:00 UTC');
  assert.equal(Number(f.corregido), 1);
  const s = (await db.execute({ sql: 'SELECT resuelto_por FROM solicitudes WHERE id = ?', args: [id] })).rows[0];
  assert.equal(s.resuelto_por, 'ADMIN');
  const a = (await db.execute("SELECT payload FROM evento_auditoria WHERE tipo_evento = 'CORRECCION_APLICADA'")).rows;
  assert.equal(a.length, 1);
  assert.equal(JSON.parse(a[0].payload).despues.hora, '18:00:00');
});

test('las correcciones antiguas guardadas en hora UTC se reparan una sola vez', async () => {
  const mal = Date.UTC(2026, 10, 20, 9, 0); // «09:00» guardado como hora UTC por el fallo
  await F('Albert', 'entrada', '2026-11-20', '09:00:00', { ts: mal, corregido: 1 });
  await F('Albert', 'salida', '2026-11-20', '17:00:00', { corregido: 1 }); // ya bien: no se toca
  const r = await repararHorasCorregidas(db);
  assert.equal(r.reparados, 1);
  const filas = (await db.execute("SELECT tipo, timestamp FROM fichajes WHERE empleado = 'Albert' ORDER BY tipo")).rows;
  assert.equal(Number(filas.find((f) => f.tipo === 'entrada').timestamp), msDeMadrid('2026-11-20', '09:00'));
  assert.equal(Number(filas.find((f) => f.tipo === 'salida').timestamp), msDeMadrid('2026-11-20', '17:00'));
  assert.equal((await repararHorasCorregidas(db)).reparados, 0, 'la segunda vez ya no hace nada');
  const a = (await db.execute("SELECT COUNT(*) AS n FROM evento_auditoria WHERE tipo_evento = 'FICHAJES_REPARADOS'")).rows[0];
  assert.equal(Number(a.n), 1, 'queda constancia de qué se cambió');
});

test('registro de jornada de una persona: días, tramos, descansos, total y correcciones', async () => {
  const reg = await registroDeJornada(db, { empleado: 'Paola', desde: '2026-12-01', hasta: '2026-12-31' });
  assert.equal(reg.dias.length, 2);
  const d2 = reg.dias.find((d) => d.fecha === '2026-12-02');
  assert.deepEqual(d2.tramos.map((t) => [t.entrada, t.salida, t.descanso_min]), [['10:00', '18:00', 30]]);
  assert.equal(d2.minutos, 450);
  assert.equal(d2.corregido, true);
  const d5 = reg.dias.find((d) => d.fecha === '2026-12-05');
  assert.deepEqual(d5.tramos.map((t) => [t.entrada, t.salida]), [['18:00', '02:00 (+1)']]);
  assert.equal(reg.total_min, 450 + 480);
  assert.equal(reg.correcciones.length, 1);
  assert.equal(reg.correcciones[0].resuelto_por, 'Gerencia');
  assert.equal(reg.correcciones[0].motivo, undefined, 'el motivo es personal: no sale en el registro');
  assert.match(reg.huella, /^[0-9a-f]{64}$/);
  const otra = await registroDeJornada(db, { empleado: 'Paola', desde: '2026-12-01', hasta: '2026-12-31' });
  assert.equal(otra.huella, reg.huella, 'mismos datos, misma huella');
});

test('el PDF del registro es un PDF de verdad', async () => {
  const reg = await registroDeJornada(db, { empleado: 'Paola', desde: '2026-12-01', hasta: '2026-12-31' });
  const pdf = await pdfRegistro(reg, { generado: msDeMadrid('2027-01-02', '10:00') });
  assert.equal(Buffer.from(pdf.slice(0, 5)).toString(), '%PDF-');
  const { PDFDocument } = await import('pdf-lib');
  assert.ok((await PDFDocument.load(pdf)).getPageCount() >= 1);
});

const llamar = async (headers, query) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ query: { modulo: 'registro', ...query }, headers }), res, {});
  return res;
};
const PERIODO = { empleado: 'Paola', desde: '2026-12-01', hasta: '2026-12-31' };

test('el registro en PDF lo descarga solo gerencia (el empleado no, por decisión de gerencia)', async () => {
  assert.equal((await llamar({}, PERIODO)).statusCode, 401);
  assert.equal((await llamar({ 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') }, PERIODO)).statusCode, 403);
  const adm = await llamar({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') }, PERIODO);
  assert.equal(adm.statusCode, 200);
  assert.equal(adm.headers['Content-Type'], 'application/pdf');
  assert.match(adm.headers['Content-Disposition'], /Registro de jornada Paola 2026-12-01 a 2026-12-31\.pdf/);
  const suya = await llamar({ 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') }, PERIODO);
  assert.equal(suya.statusCode, 403, 'el empleado no se descarga el suyo: si lo pide, se lo da gerencia');
  const ajena = await llamar({ 'x-sesion-empleado': emitirSesionEmpleado('Albert', 'h2') }, PERIODO);
  assert.equal(ajena.statusCode, 403);
  const largo = await llamar({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') }, { ...PERIODO, desde: '2025-01-01' });
  assert.equal(largo.statusCode, 400, 'como mucho un año por documento');
});
