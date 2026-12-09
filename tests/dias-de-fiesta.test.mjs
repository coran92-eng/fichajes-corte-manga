// El calendario marca los festivos, sus vísperas y los días especiales (Coran, 9 dic 2026: «el 25 está
// marcado como fuerte y en el calendario no lo ha hecho así; el 26 es festivo en Cataluña; el 24 es
// víspera y tiene que estar muy bien cubierto»). Misma regla que el motor (motor/src/horarios/calendario.py):
// un día laborable con el siguiente festivo fuerte o fin de semana va como un viernes; un festivo fuerte
// o fin de semana con el siguiente también libre, como un sábado; si el siguiente es laborable, como un domingo.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.TURSO_DATABASE_URL = 'file:' + join(mkdtempSync(join(tmpdir(), 'fiesta-')), 'f.db');
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { prepararBolsa, cargarFestivosOficiales } = await import('../api/_festivos.js');
const { tiposDeDia } = await import('../api/_cuadrante.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');

const db = createClient({ url: process.env.TURSO_DATABASE_URL });
const CM = 'Corte de Manga';
const MDR = 'La Sastreria MDR';
const NAVIDAD = '2026-12-21';
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };

before(async () => {
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await prepararBolsa(db);
  await crearEmpleados(db, [['Carlos', 'h1'], ['Mare', 'h2']]);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre = 'Mare'", args: [MDR] });
  // Como en producción: los festivos oficiales los carga la app (Navidad de todos; Sant Esteve, de Barcelona).
  await cargarFestivosOficiales(db);
});

const porFecha = (dias) => Object.fromEntries(dias.map((d) => [d.fecha.slice(8), d]));

test('semana de Navidad en Barcelona: 24 víspera (como un viernes), 25 y 26 festivos (como un sábado)', async () => {
  const d = porFecha(await tiposDeDia(db, CM, NAVIDAD));
  assert.deepEqual(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.como])),
    { 21: 'L', 22: 'M', 23: 'X', 24: 'V', 25: 'S', 26: 'S', 27: 'D' });
  assert.equal(d[24].clase, 'vispera');
  assert.match(d[24].texto, /Víspera de Navidad/);
  assert.match(d[24].detalle, /como un viernes/);
  assert.equal(d[25].clase, 'festivo');
  assert.match(d[25].texto, /Navidad/);
  assert.match(d[25].detalle, /como un sábado/);
  assert.equal(d[26].clase, 'festivo');
  assert.match(d[26].texto, /Sant Esteve/);
  assert.equal(d[21].clase, '');
  assert.equal(d[27].clase, '');
});

test('en Madrid, Sant Esteve no es festivo: el 26 es un sábado normal', async () => {
  const d = porFecha(await tiposDeDia(db, MDR, NAVIDAD));
  assert.equal(d[25].clase, 'festivo');
  assert.equal(d[26].clase, '');
  assert.equal(d[24].como, 'V');
});

test('un festivo «normal» se marca, pero va como su día y no hace víspera', async () => {
  await db.execute("INSERT INTO horario_festivos (fecha, nombre, modo, centros) VALUES ('2027-03-03', 'Prueba normal', 'normal', '')");
  const d = porFecha(await tiposDeDia(db, CM, '2027-03-01'));
  assert.equal(d['03'].clase, 'festivo');
  assert.match(d['03'].detalle, /como un día normal/);
  assert.equal(d['03'].como, 'X');
  assert.equal(d['02'].clase, '');
  assert.equal(d['02'].como, 'M');
});

test('un día especial manda sobre el resto, y enseña su refuerzo', async () => {
  // Nochebuena como un domingo y con uno más en sala de 17:00 a 23:00 (franjas 19 a 31).
  await db.execute({ sql: "INSERT INTO horario_especiales (fecha, plantilla, refuerzos, notas) VALUES ('2026-12-24', 'D', ?, 'Nochebuena')",
    args: ['[{"desde":19,"hasta":31,"area":"sala","personas":1}]'] });
  const d = porFecha(await tiposDeDia(db, CM, NAVIDAD));
  assert.equal(d[24].como, 'D');
  assert.match(d[24].detalle, /como un domingo/);
  assert.match(d[24].detalle, /\+1 en sala de 17:00 a 23:00/);
  assert.match(d[24].texto, /Víspera de Navidad/);
  await db.execute("DELETE FROM horario_especiales WHERE fecha = '2026-12-24'");
});

test('el cuadrante lleva la marca de cada día; y la semana en Horarios, cómo va a ir cada día', async () => {
  const res = respuesta();
  await atenderModulo(db, peticion({ query: { modulo: 'cuadrante', centro: CM, lunes: NAVIDAD }, headers: ADMIN }), res, {});
  assert.equal(res.statusCode, 200);
  const d = porFecha(res.body.dias);
  assert.equal(d[24].marca.clase, 'vispera');
  assert.equal(d[25].marca.clase, 'festivo');
  assert.equal(d[22].marca, null);

  const res2 = respuesta();
  await atenderModulo(db, peticion({ query: { modulo: 'gestion', que: 'semana', centro: CM, lunes: NAVIDAD }, headers: ADMIN }), res2, {});
  assert.equal(res2.statusCode, 200);
  const dias = res2.body.dias.filter((x) => x.clase);
  assert.deepEqual(dias.map((x) => x.fecha), ['2026-12-24', '2026-12-25', '2026-12-26']);
});
