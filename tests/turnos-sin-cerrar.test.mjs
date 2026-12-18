// Turnos sin cerrar: una entrada de otro día sin salida bloquea la ENTRADA de hoy en el móvil,
// y hasta ahora no se veía ni en el iPad del bar ni (si tenía más de 8 días) en «Arreglar fichajes».
process.env.TZ = 'Europe/Madrid';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'sin-cerrar-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const { emitirSesionEmpleado, emitirSesionResponsable, initSchema } = await import('../api/_tareas-lib.js');
const { esTurnoOlvidado, turnosSinCerrar } = await import('../api/_turnos-sin-cerrar.js');
const { turnosAbiertos } = await import('../api/mantenimiento.js');
const { verHoy } = await import('../api/_hoy.js');
const fichajes = (await import('../api/fichajes.js')).default;
await import('../turno-olvidado.js');
const cliente = globalThis.TurnoOlvidado;

const CM = 'Corte de Manga';
const SB = 'La Sastreria BCN';
const H = 3600_000;
const db = createClient({ url: URL_BD });
const llamar = async (req) => { const res = respuesta(); await fichajes(req, res); return res; };
const ms = (s) => new Date(s).getTime(); // hora de Madrid (TZ fijada arriba)
const AHORA = Date.now(); // los datos van relativos a ahora: la prueba no depende del día en que se pase

async function fichaje(empleado, tipo, cuando, centro = CM) {
  const d = new Date(cuando);
  const p = (n) => String(n).padStart(2, '0');
  await db.execute({
    sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES (?, ?, ?, ?, ?, ?)',
    args: [empleado, tipo, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
      `${p(d.getHours())}:${p(d.getMinutes())}:00`, cuando, centro],
  });
}

before(async () => {
  await crearEmpleados(db, [['Niko', 'h1'], ['Ana', 'h2'], ['Bea', 'h3'], ['Cyrus', 'h4'], ['Eva', 'h5'], ['Sole', 'h6']]);
  await db.execute(`UPDATE empleados SET centro = '${SB}' WHERE nombre = 'Sole'`);
  await initSchema(db);
  await llamar(peticion({ headers: { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') } })); // crea las tablas
  await fichaje('Niko', 'entrada', AHORA - 10 * 24 * H);            // se fue sin fichar hace 10 días
  await fichaje('Ana', 'entrada', AHORA - 26 * H);
  await fichaje('Ana', 'salida', AHORA - 18 * H);                    // cerrado: no sale
  await fichaje('Bea', 'entrada', AHORA - 30 * H, SB);
  await fichaje('Bea', 'salida', AHORA - 22 * H, CM);                // salida en otro local: cerrado igual
  await fichaje('Cyrus', 'entrada', AHORA - 1 * H);                  // está trabajando
  await fichaje('Eva', 'entrada', AHORA - 50 * H, SB);               // su local es CM, el turno abierto es de SB
  await fichaje('Eva', 'inicio_descanso', AHORA - 47 * H, SB);
});

test('la regla: entrada de otra jornada (corte a las 07:00) y de hace más de 12 h', () => {
  const casos = [
    ['2026-12-17T18:00', '2026-12-18T19:38', true, 'ayer por la tarde, sin salida'],
    ['2026-12-18T10:00', '2026-12-18T22:30', false, 'turno largo de hoy: puede seguir dentro'],
    ['2026-12-17T22:00', '2026-12-18T03:00', false, 'noche que cruza medianoche: misma jornada'],
    ['2026-12-17T23:00', '2026-12-18T08:00', false, 'otra jornada pero solo 9 h'],
    ['2026-12-08T19:00', '2026-12-18T19:38', true, 'de hace 10 días'],
  ];
  for (const [entrada, ahora, esperado, porque] of casos) {
    assert.equal(esTurnoOlvidado(ms(entrada), ms(ahora)), esperado, `servidor: ${porque}`);
    assert.equal(cliente.esTurnoOlvidado(ms(entrada), ms(ahora)), esperado, `móvil: ${porque}`);
  }
});

test('turnosSinCerrar mira la última marca de cada uno, de cualquier local y sin límite de días', async () => {
  const t = await turnosSinCerrar(db, AHORA);
  assert.deepEqual(t.map((x) => x.empleado), ['Niko', 'Eva', 'Cyrus']);
  const eva = t.find((x) => x.empleado === 'Eva');
  assert.equal(eva.centro, SB);
  assert.equal(eva.ultimo_tipo, 'inicio_descanso');
  assert.equal(eva.timestamp, AHORA - 50 * H, 'la hora es la de la entrada, no la del descanso');
});

test('«Arreglar fichajes» ya enseña el de hace 10 días y no da por abierto a quien cerró en otro local', async () => {
  const cm = (await turnosAbiertos(db, CM)).map((x) => x.empleado);
  assert.ok(cm.includes('Niko'), 'antes solo miraba 8 días');
  assert.ok(!cm.includes('Eva'), 'su turno abierto es de La Sastrería');
  const sb = (await turnosAbiertos(db, SB)).map((x) => x.empleado);
  assert.deepEqual(sb, ['Eva'], 'Bea cerró en Corte de Manga: no está abierta en La Sastrería');
});

test('Hoy avisa también de los turnos sin cerrar de hace más de 3 días', async () => {
  const h = await verHoy(db, AHORA);
  assert.deepEqual(h.sinCerrar.map((s) => s.empleado).sort(), ['Eva', 'Niko']);
});

test('el iPad y el equipo del local ven quién tiene un turno olvidado; nadie más', async () => {
  const pedir = (headers, centro = CM) => llamar(peticion({ query: { recurso: 'sin-cerrar', centro }, headers }));
  assert.equal((await pedir({})).statusCode, 401);
  assert.equal((await pedir({ 'x-sesion': emitirSesionEmpleado('Sole', 'h6') })).statusCode, 403, 'Sole es de La Sastrería');

  const r = await pedir({ 'x-sesion': emitirSesionEmpleado('Cyrus', 'h4') });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.body.map((x) => x.empleado), ['Niko', 'Eva'], 'Cyrus entró hace 1 h; Eva es de CM aunque el turno sea de SB');
  assert.deepEqual(Object.keys(r.body[0]).sort(), ['centro', 'desde', 'empleado', 'fecha', 'hora']);

  const gerencia = await pedir({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') }, SB);
  assert.deepEqual(gerencia.body.map((x) => x.empleado), ['Eva']);
});
