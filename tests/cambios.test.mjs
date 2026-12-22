// Cambios de turno entre compañeros: uno pide, el otro acepta y gerencia aprueba.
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
const { verHoy } = await import('../api/_hoy.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const AHORA = msDeMadrid('2026-12-08', '12:00');
const push = [];
const deps = { ahora: () => AHORA, enviarPush: async (_db, a, c) => { push.push({ a, ...c }); return { enviados: 1 }; }, avisarTelegram: async () => {} };
const PAOLA = { 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') };
const ALBERT = { 'x-sesion-empleado': emitirSesionEmpleado('Albert', 'h2') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const ids = {};

const llamar = async (headers, { method = 'GET', query = {}, body = {} } = {}) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo: 'cambios', ...query }, body, headers }), res, deps);
  return res;
};
const pedir = (headers, body) => llamar(headers, { method: 'POST', query: { accion: 'pedir' }, body });

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Albert', 'h2'], ['Mare', 'h3']]);
  await db.execute("UPDATE empleados SET centro = 'La Sastreria BCN' WHERE nombre = 'Mare'");
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  const H = async (clave, emp, fecha, e, s) => {
    const r = await db.execute({
      sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, 'x', 'validado', 1)",
      args: [emp, emp === 'Mare' ? 'La Sastreria BCN' : CM, fecha, e, s],
    });
    ids[clave] = Number(r.lastInsertRowid);
  };
  await H('paola10', 'Paola', '2026-12-10', '10:00', '18:00');
  await H('albert10', 'Albert', '2026-12-10', '12:00', '16:00');
  await H('albert11noche', 'Albert', '2026-12-11', '18:00', '02:00');
  await H('paola12', 'Paola', '2026-12-12', '10:00', '18:00');
  await H('paola14', 'Paola', '2026-12-14', '10:00', '18:00');
  await H('albert15', 'Albert', '2026-12-15', '10:00', '18:00');
  await H('paolaAyer', 'Paola', '2026-12-07', '10:00', '18:00');
  await H('mare12', 'Mare', '2026-12-12', '10:00', '18:00');
});

test('no se cede un turno a quien ya trabaja a esa hora', async () => {
  const r = await pedir(PAOLA, { horario_id: ids.paola10, companero: 'Albert' });
  assert.equal(r.statusCode, 409);
  assert.match(r.body.error, /Albert ya trabaja/);
});

test('ni turnos pasados, ni de otro, ni a alguien de otro local', async () => {
  assert.equal((await pedir(PAOLA, { horario_id: ids.paolaAyer, companero: 'Albert' })).statusCode, 400);
  assert.equal((await pedir(PAOLA, { horario_id: ids.albert15, companero: 'Albert' })).statusCode, 403, 'no puedes ofrecer un turno que no es tuyo');
  assert.equal((await pedir(PAOLA, { horario_id: ids.paola12, companero: 'Mare' })).statusCode, 400);
  assert.equal((await pedir({}, { horario_id: ids.paola12, companero: 'Albert' })).statusCode, 401);
});

test('ceder: el compañero recibe el aviso y quien aprueba ve si le quedan menos de 12 h de descanso', async () => {
  const r = await pedir(PAOLA, { horario_id: ids.paola12, companero: 'Albert', mensaje: 'tengo médico' });
  assert.equal(r.statusCode, 201);
  ids.cesion = r.body.id;
  assert.ok(r.body.avisos.some((a) => /descanso de 8 h/.test(a)), 'Albert sale a las 02:00 y entraría a las 10:00');
  assert.deepEqual(push.at(-1).a, ['Albert']);
  assert.match(push.at(-1).titulo, /Paola te pide/);
  const dup = await pedir(PAOLA, { horario_id: ids.paola12, companero: 'Albert' });
  assert.equal(dup.statusCode, 409, 'ya hay un cambio pedido de ese turno');
});

test('responde solo el compañero; al aceptar pasa a gerencia y sale en «Hoy»', async () => {
  const resp = (h, acepta) => llamar(h, { method: 'POST', query: { accion: 'responder' }, body: { id: ids.cesion, acepta } });
  assert.equal((await resp(PAOLA, true)).statusCode, 403);
  const ok = await resp(ALBERT, true);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.estado, 'espera_gerencia');
  const aviso = (await db.execute("SELECT nivel FROM avisos_gerencia WHERE tipo = 'cambio_turno'")).rows;
  assert.equal(aviso[0].nivel, 'momento');
  const hoy = await verHoy(db, AHORA);
  assert.equal(hoy.cambios.length, 1);
  assert.equal(hoy.cambios[0].solicitante, 'Paola');
  assert.ok(hoy.pendientes >= 1);
});

test('al aprobarlo cambia el horario, se avisa a los dos y queda auditado', async () => {
  const res = (h, aprobar) => llamar(h, { method: 'POST', query: { accion: 'resolver' }, body: { id: ids.cesion, aprobar } });
  assert.equal((await res(ALBERT, true)).statusCode, 403, 'un empleado no aprueba');
  const ok = await res(ENC, true);
  assert.equal(ok.statusCode, 200);
  const h = (await db.execute({ sql: 'SELECT empleado FROM horarios WHERE id = ?', args: [ids.paola12] })).rows[0];
  assert.equal(h.empleado, 'Albert');
  const avisados = push.slice(-2).flatMap((p) => p.a).sort();
  assert.deepEqual(avisados, ['Albert', 'Paola']);
  const a = (await db.execute("SELECT COUNT(*) AS n FROM evento_auditoria WHERE tipo_evento = 'CAMBIO_TURNO'")).rows[0];
  assert.equal(Number(a.n), 1);
  assert.equal((await verHoy(db, AHORA)).cambios.length, 0);
});

test('cambiar un turno por otro del compañero los intercambia', async () => {
  const r = await pedir(PAOLA, { horario_id: ids.paola14, companero: 'Albert', horario_id_companero: ids.albert15 });
  assert.equal(r.statusCode, 201);
  await llamar(ALBERT, { method: 'POST', query: { accion: 'responder' }, body: { id: r.body.id, acepta: true } });
  await llamar(ENC, { method: 'POST', query: { accion: 'resolver' }, body: { id: r.body.id, aprobar: true } });
  const quien = async (id) => (await db.execute({ sql: 'SELECT empleado FROM horarios WHERE id = ?', args: [id] })).rows[0].empleado;
  assert.equal(await quien(ids.paola14), 'Albert');
  assert.equal(await quien(ids.albert15), 'Paola');
});

test('cada uno ve sus turnos, los de sus compañeros y lo que le han pedido', async () => {
  const r = await llamar(PAOLA);
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.mios.every((t) => t.fecha >= '2026-12-08'), 'solo turnos que no han empezado');
  assert.ok(r.body.companeros.some((c) => c.nombre === 'Albert'));
  assert.ok(!r.body.companeros.some((c) => c.nombre === 'Mare'), 'solo su local');
  assert.equal(r.body.enviadas.length, 2);
});

test('no se pasa un turno a quien ese día está de vacaciones, de baja o ya no trabaja aquí', async () => {
  const H = async (emp, fecha) => Number((await db.execute({
    sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, '18:00', '01:30', 'x', 'validado', 1)",
    args: [emp, CM, fecha],
  })).lastInsertRowid);
  const nochevieja = await H('Paola', '2026-12-31');
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Albert', '2026-12-28', '2027-01-03', 'vacaciones')");
  const v = await pedir(PAOLA, { horario_id: nochevieja, companero: 'Albert' });
  assert.equal(v.statusCode, 409);
  assert.match(v.body.error, /Albert está de vacaciones/);

  // Una baja sin fecha de vuelta también vale, y no se cuenta al compañero de qué es.
  const enero = await H('Paola', '2027-01-08');
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Albert', '2027-01-05', '', 'baja')");
  const b = await pedir(PAOLA, { horario_id: enero, companero: 'Albert' });
  assert.equal(b.statusCode, 409);
  assert.match(b.body.error, /Albert no está disponible/);
  assert.doesNotMatch(b.body.error, /baja/);

  // Aceptado antes de que le dieran de baja en la empresa: al aprobar se frena.
  const dia20 = await H('Paola', '2026-12-20');
  const r = await pedir(PAOLA, { horario_id: dia20, companero: 'Albert' });
  assert.equal(r.statusCode, 201);
  await llamar(ALBERT, { method: 'POST', query: { accion: 'responder' }, body: { id: r.body.id, acepta: true } });
  await db.execute("INSERT INTO horario_fichas (empleado, centro, baja) VALUES ('Albert', 'Corte de Manga', '2026-12-19')");
  const ok = await llamar(ENC, { method: 'POST', query: { accion: 'resolver' }, body: { id: r.body.id, aprobar: true } });
  assert.equal(ok.statusCode, 409);
  assert.match(ok.body.error, /Albert no está de alta/);
});
