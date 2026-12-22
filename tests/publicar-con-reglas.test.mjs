import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

// Publicar vuelve a comprobar las reglas: con la función de Vercel de verdad y una base sqlite.
process.env.TURSO_DATABASE_URL = 'file:' + join(mkdtempSync(join(tmpdir(), 'publicar-')), 'p.db');
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'auth-de-prueba';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'adm';
const { default: handler } = await import('../api/horarios.js');
const { getDbClient } = await import('../api/_db.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { emitirSesionResponsable } = await import('../api/_tareas-lib.js');

const db = getDbClient();
const CENTRO = 'Corte de Manga';
const cabecera = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
await crearEmpleados(db, [['Ana', 'h'], ['Bea', 'h']]);
await prepararEsquemaHorarios(db, { forzar: true });
for (const n of ['Ana', 'Bea']) {
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, horas_contrato) VALUES (?, ?, 40)", args: [n, CENTRO] });
}

const poner = async (empleado, fecha, entrada, salida, semana = '2027-W02') => Number((await db.execute({
  sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, creado_en) VALUES (?, ?, ?, ?, ?, ?, 0)",
  args: [empleado, CENTRO, fecha, entrada, salida, semana],
})).lastInsertRowid);
const estados = async (semana = '2027-W02') => (await db.execute({ sql: 'SELECT estado FROM horarios WHERE semana = ?', args: [semana] })).rows.map((f) => f.estado);
const publicar = async (body) => {
  const res = respuesta();
  await handler(peticion({ method: 'PUT', body: { estado: 'validado', ...body }, headers: cabecera }), res);
  return res;
};

test('con una regla sin cumplir no se publica sin confirmar, y se dice cuál', async () => {
  await poner('Ana', '2027-01-11', '09:00', '20:00');
  const res = await publicar({ semana: '2027-W02', centro: CENTRO });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.requiere_confirmacion, true);
  assert.deepEqual(res.body.incidencias.map((i) => [i.codigo, i.empleado]), [['JORNADA_MAS_9H', 'Ana']]);
  assert.match(res.body.error, /Ana/);                // las pantallas antiguas enseñan solo el error
  assert.match(res.body.error, /Horarios automáticos/);
  assert.deepEqual(await estados(), ['pendiente']);
});

test('«publicar igualmente» publica y deja en la auditoría quién y qué reglas', async () => {
  const res = await publicar({ semana: '2027-W02', centro: CENTRO, confirmar: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.filas, 1);
  assert.deepEqual(await estados(), ['validado']);
  const a = (await db.execute("SELECT * FROM evento_auditoria WHERE tipo_evento = 'HORARIO_PUBLICADO_CON_AVISOS'")).rows;
  assert.equal(a.length, 1);
  const p = JSON.parse(a[0].payload);
  assert.equal(p.confirmado_por, 'Gerencia');
  assert.equal(p.reglas[0].codigo, 'JORNADA_MAS_9H');
});

test('una semana que cumple se publica sin preguntar y sin apunte', async () => {
  await poner('Bea', '2027-01-18', '09:00', '17:00', '2027-W03');
  const res = await publicar({ semana: '2027-W03', centro: CENTRO });
  assert.equal(res.statusCode, 200);
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM evento_auditoria")).rows[0].n, 1);
});

test('turnos sueltos: se miran las reglas de quien se valida, no las de los demás', async () => {
  const bea = await poner('Bea', '2027-01-12', '09:00', '13:00');   // Ana sigue con 11 h
  assert.equal((await publicar({ ids: [bea] })).statusCode, 200);
  const otra = await poner('Bea', '2027-01-13', '09:00', '20:00');
  const res = await publicar({ ids: [otra] });
  assert.equal(res.statusCode, 409);
  assert.deepEqual([...new Set(res.body.incidencias.map((i) => i.empleado))], ['Bea']);
});

test('rechazar no comprueba nada', async () => {
  const res = respuesta();
  await handler(peticion({ method: 'PUT', body: { estado: 'rechazado', semana: '2027-W02', centro: CENTRO }, headers: cabecera }), res);
  assert.equal(res.statusCode, 200);
});

test('el motor que falla sin decir semana avisa igual, una vez al día', async () => {
  process.env.MOTOR_SECRET = 'motor-de-prueba';
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-02-01', 0, 0, 'generando')", args: [CENTRO] });
  for (let i = 0; i < 2; i++) {
    const res = respuesta();
    await handler(peticion({ method: 'POST', query: { modulo: 'avisos' }, headers: { 'x-motor-clave': 'motor-de-prueba' }, body: { tipo: 'error', pasada: true, centro: CENTRO, lunes: '' } }), res);
    assert.equal(res.statusCode, 200);
  }
  const avisos = (await db.execute("SELECT titulo FROM avisos_gerencia WHERE tipo = 'motor_error'")).rows;
  assert.deepEqual(avisos.map((a) => a.titulo), ['No se pudo generar el horario del 01/02']);
});
