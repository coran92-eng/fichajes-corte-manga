// Declarar las horas de los festivos de 2025 y 2026: cada uno las justifica día a día y gerencia las revisa.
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
const { cargarFestivosOficiales, bolsaDe, prepararBolsa, declararFestivos } = await import('../api/_festivos.js');
const { verHoy } = await import('../api/_hoy.js');

const db = baseDePrueba();
const CM = 'Corte de Manga';
const AHORA = msDeMadrid('2026-12-10', '12:00');
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const JECKO = { 'x-sesion-empleado': emitirSesionEmpleado('Jecko', 'h1') };
const PAOLA = { 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h2') };
const push = [];
const deps = { ahora: () => AHORA, enviarPush: async (_db, a, c) => { push.push({ a, ...c }); return { enviados: 1 }; }, avisarTelegram: async () => {} };
const llamar = async (headers, { method = 'GET', query = {}, body = {} } = {}) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo: 'festivos', ...query }, body, headers }), res, deps);
  return res;
};
const declarar = (h, lineas) => llamar(h, { method: 'POST', query: { accion: 'declarar' }, body: { lineas } });

const T = (fecha, desde, hasta, nota = 'Turno de comidas en cocina') => ({ tipo: 'trabajado', fecha, desde, hasta, nota });

before(async () => {
  await crearEmpleados(db, [['Jecko', 'h1'], ['Paola', 'h2']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL,
    fecha TEXT NOT NULL, hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0)`);
  await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, ?, ?, 1)', args: ['Jecko', CM, 'cocina', 40] });
  await prepararBolsa(db);
  await cargarFestivosOficiales(db);
  const F = (tipo, fecha, hora) => db.execute({ sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES ('Jecko', ?, ?, ?, ?, ?)", args: [tipo, fecha, hora, msDeMadrid(fecha, hora), CM] });
  await F('entrada', '2026-12-08', '18:00'); await F('salida', '2026-12-09', '02:00'); // fichado, pero sin declarar
});

test('cada línea se comprueba: festivo de su local, fechas y horas con sentido', async () => {
  const r = await declarar(JECKO, [
    { tipo: 'devuelto', fecha: '2026-01-12', horas: 8, origen: '2025-12-25' },   // sale de un festivo de este mismo envío
    T('2025-12-25', '12:00', '20:00'),
    T('2025-12-24', '12:00', '20:00'),
    T('2026-12-10', '12:00', '20:00'),
    T('2024-12-25', '12:00', '20:00'),
    T('2025-12-26', '06:00', '23:00'),
    T('2026-01-01', '12:00', '20:00', 'vine'),
    { ...T('2026-01-06', '', '') },
  ]);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.aceptadas, 2);
  const err = Object.fromEntries(r.body.errores.map((e) => [e.fecha, e.motivo]));
  assert.match(err['2025-12-24'], /no es festivo/);
  assert.match(err['2026-12-10'], /ya han pasado/);
  assert.match(err['2024-12-25'], /desde el 1 de enero de 2025/);
  assert.match(err['2025-12-26'], /horas/);
  assert.match(err['2026-01-01'], /Explica qué turno/, 'sin justificar no entra');
  assert.match(err['2026-01-06'], /qué hora a qué hora/);
  assert.equal(r.body.errores.find((e) => e.fecha === '2025-12-24').linea, 2, 'qué línea del formulario falla');
  const aviso = (await db.execute("SELECT nivel, titulo FROM avisos_gerencia WHERE tipo = 'festivos_declarados'")).rows;
  assert.equal(aviso.length, 1);
  assert.match(aviso[0].titulo, /Jecko/);
  const dup = await declarar(JECKO, [T('2025-12-25', '12:00', '20:00')]);
  assert.match(dup.body.errores[0].motivo, /ya lo has declarado/);
});

test('lo declarado no cuenta hasta que gerencia lo revisa; «Hoy» lo enseña', async () => {
  const b = await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA });
  assert.equal(b.saldo_h, 0, 'ni siquiera el festivo de 2026 que fichó: lo tiene que meter él');
  assert.equal(b.declaraciones.filter((d) => d.estado === 'pendiente').length, 2);
  assert.ok(b.declaraciones.every((d) => 'fichado_h' in d && 'horario_h' in d), 'con lo que dicen los fichajes y el horario de ese día, para comprobarlo');
  const hoy = await verHoy(db, AHORA);
  assert.deepEqual(hoy.declaraciones.map((x) => [x.empleado, x.lineas]), [['Jecko', 2]]);
});

test('gerencia aprueba (pudiendo cambiar las horas) o rechaza; entra en la bolsa y se avisa', async () => {
  const b = await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA });
  const navidad = b.declaraciones.find((d) => d.fecha === '2025-12-25');
  const devuelto = b.declaraciones.find((d) => d.fecha === '2026-01-12');
  assert.equal((await llamar(JECKO, { method: 'POST', query: { accion: 'revisar' }, body: { id: navidad.id, aprobar: true } })).statusCode, 403);
  assert.equal((await llamar(ENC, { method: 'POST', query: { accion: 'revisar' }, body: { id: navidad.id, aprobar: true } })).statusCode, 403);
  const pronto = await llamar(ADMIN, { method: 'POST', query: { accion: 'revisar' }, body: { id: devuelto.id, aprobar: true } });
  assert.equal(pronto.statusCode, 409);
  assert.match(pronto.body.error, /no está aprobado/, 'no se recupera de un festivo sin aprobar');
  assert.equal((await llamar(ADMIN, { method: 'POST', query: { accion: 'revisar' }, body: { id: navidad.id, aprobar: true, horas: 7, nota: 'fueron 7' } })).statusCode, 200);
  const demas = await llamar(ADMIN, { method: 'POST', query: { accion: 'revisar' }, body: { id: devuelto.id, aprobar: true } });
  assert.match(demas.body.error, /solo quedan 7 h/, 'ni más horas de las que generó');
  assert.equal((await llamar(ADMIN, { method: 'POST', query: { accion: 'revisar' }, body: { id: devuelto.id, aprobar: true, horas: 6 } })).statusCode, 200);
  const despues = await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA });
  assert.deepEqual(despues.movimientos.filter((m) => m.tipo.startsWith('declarado')).map((m) => [m.fecha, m.tipo, m.horas]),
    [['2025-12-25', 'declarado', 7], ['2026-01-12', 'declarado_devuelto', -6]]);
  assert.equal(despues.saldo_h, 1);
  const g = despues.festivos_generados.find((x) => x.fecha === '2025-12-25');
  assert.equal(g.queda_h, 1);
  assert.deepEqual(g.usos.map((u) => [u.fecha, u.horas]), [['2026-01-12', 6]], 'cada hora recuperada, con el festivo que la generó');
  assert.ok(push.some((p) => p.a.includes('Jecko') && /festivos/i.test(p.titulo)));
  assert.equal((await verHoy(db, AHORA)).declaraciones.length, 0);
});

test('si gerencia ya metió un saldo de partida, no se puede declarar lo que ese saldo ya cubre', async () => {
  await llamar(ADMIN, { method: 'PUT', query: { accion: 'inicio' }, body: { empleado: 'Paola', inicio: '2026-11-03', saldo_inicial_h: 96 } });
  const r = await declarar(PAOLA, [T('2025-12-25', '12:00', '20:00')]);
  assert.match(r.body.errores[0].motivo, /saldo de partida/);
});

test('cada uno declara solo lo suyo y ve qué festivos puede declarar', async () => {
  const r = await llamar(JECKO, { query: { nombre: 'Jecko' } });
  assert.ok(r.body.festivos_declarables.some((f) => f.fecha === '2025-06-09'), 'la Segunda Pascua de 2025 en Barcelona');
  assert.ok(r.body.festivos_declarables.some((f) => f.fecha === '2026-12-08'), 'también el que fichó: la app no lo da por hecho');
  assert.ok(!r.body.festivos_declarables.some((f) => f.fecha === '2025-12-25'), 'ni el ya declarado');
  const ajeno = await llamar(ADMIN, { method: 'POST', query: { accion: 'declarar' }, body: { lineas: [{ tipo: 'trabajado', fecha: '2025-12-26', horas: 8 }] } });
  assert.equal(ajeno.statusCode, 403, 'se declara con el PIN de cada uno');
});

test('un día recuperado: hay que decir de qué festivo sale y no gastar más de lo que queda', async () => {
  const D = (fecha, horas, origen) => ({ tipo: 'devuelto', fecha, horas, origen });
  const r = await declarar(JECKO, [D('2026-02-02', 8, ''), D('2026-02-03', 8, '2025-11-01'), D('2026-02-04', 2, '2025-12-25'), D('2026-02-05', 1, '2025-12-25')]);
  assert.deepEqual(r.body.errores.map((e) => e.linea), [0, 1, 2]);
  assert.match(r.body.errores[0].motivo, /de qué festivo/);
  assert.match(r.body.errores[1].motivo, /Declara antes el festivo/);
  assert.match(r.body.errores[2].motivo, /solo te quedan 1 h/);
  assert.equal(r.body.aceptadas, 1);
  const otra = await declarar(JECKO, [D('2026-02-06', 1, '2025-12-25')]);
  assert.match(otra.body.errores[0].motivo, /solo te quedan 0 h/, 'cuenta lo que ya tiene declarado sin revisar');
});

test('cada uno quita lo suyo mientras nadie lo haya revisado', async () => {
  const b = (await llamar(JECKO, { query: { nombre: 'Jecko' } })).body;
  const suya = b.declaraciones.find((d) => d.fecha === '2026-02-05'), revisada = b.declaraciones.find((d) => d.fecha === '2025-12-25');
  const quitar = (h, id) => llamar(h, { method: 'DELETE', query: { accion: 'declaracion', id: String(id) } });
  assert.equal((await quitar(PAOLA, suya.id)).statusCode, 404);
  assert.equal((await quitar(JECKO, revisada.id)).statusCode, 409);
  assert.equal((await quitar(JECKO, suya.id)).statusCode, 200);
  assert.ok(!(await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA })).declaraciones.some((d) => d.fecha === '2026-02-05'));
});

// ── Lo que encontró la revisión aparte (22 dic 2026) ──
const D = (fecha, horas, origen) => ({ tipo: 'devuelto', fecha, horas, origen });
const revisar = (id, extra = { aprobar: true }) => llamar(ADMIN, { method: 'POST', query: { accion: 'revisar' }, body: { id, ...extra } });
const linea = async (fecha, tipo) => (await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA })).declaraciones.filter((d) => d.fecha === fecha && d.tipo === tipo && d.estado === 'pendiente');

test('dos envíos a la vez del mismo festivo: solo entra uno', async () => {
  await Promise.all([declarar(JECKO, [T('2026-05-01', '10:00', '18:00')]), declarar(JECKO, [T('2026-05-01', '10:00', '18:00')])]);
  assert.equal((await linea('2026-05-01', 'trabajado')).length, 1);
});

test('dos aprobaciones a la vez no gastan más de lo que generó el festivo, ni una línea se resuelve dos veces', async () => {
  const [mayo] = await linea('2026-05-01', 'trabajado');
  assert.deepEqual((await Promise.all([revisar(mayo.id), revisar(mayo.id)])).map((r) => r.statusCode).sort(), [200, 409]);
  // Como si dos móviles las hubieran mandado a la vez: 16 h de un festivo de 8.
  for (const f of ['2026-06-10', '2026-06-11']) await db.execute({ sql: "INSERT INTO festivos_declaraciones (empleado, fecha, tipo, horas, creado_en, origen) VALUES ('Jecko', ?, 'devuelto', 8, 1, '2026-05-01')", args: [f] });
  const ids = [...await linea('2026-06-10', 'devuelto'), ...await linea('2026-06-11', 'devuelto')].map((d) => d.id);
  assert.deepEqual((await Promise.all(ids.map((id) => revisar(id)))).map((x) => x.statusCode).sort(), [200, 409]);
  assert.equal((await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA })).festivos_generados.find((x) => x.fecha === '2026-05-01').queda_h, 0);
});

test('un día que ya está como compensación no se aprueba encima; un festivo de 2026 que además fichó se aprueba y cuenta una vez', async () => {
  await declarar(JECKO, [T('2026-04-06', '10:00', '18:00'), D('2026-07-01', 8, '2026-04-06')]);
  await revisar((await linea('2026-04-06', 'trabajado'))[0].id);
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Jecko', '2026-07-01', '2026-07-01', 'compensacion')");
  const r = await revisar((await linea('2026-07-01', 'devuelto'))[0].id);
  assert.equal(r.statusCode, 409);
  assert.match(r.body.error, /ya está apuntado como compensación/);
  await declarar(JECKO, [T('2026-06-24', '10:00', '12:00')]);
  for (const [t, h] of [['entrada', '10:00'], ['salida', '18:00']]) await db.execute({ sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES ('Jecko', ?, '2026-06-24', ?, ?, ?)", args: [t, h, msDeMadrid('2026-06-24', h), CM] });
  const f = await revisar((await linea('2026-06-24', 'trabajado'))[0].id);
  assert.equal(f.statusCode, 200);
  const b = await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA });
  assert.deepEqual(b.movimientos.filter((m) => m.fecha === '2026-06-24').map((m) => [m.tipo, m.horas]), [['declarado', 2]], 'las horas que declaró, no las fichadas');
});

test('no se recupera antes de generarlo, ni más de 16 h en un día', async () => {
  const antes = await declarar(JECKO, [D('2026-04-01', 4, '2026-05-01')]);
  assert.match(antes.body.errores[0].motivo, /anterior al festivo/);
  const r = await declarar(JECKO, [T('2026-08-15', '06:00', '18:00'), T('2026-09-11', '06:00', '18:00'), D('2026-10-20', 12, '2026-08-15'), D('2026-10-20', 12, '2026-09-11')]);
  assert.equal(r.body.aceptadas, 3);
  assert.match(r.body.errores[0].motivo, /pasa de 16 h/);
});

test('los festivos de 2027 no se declaran: suman solos con el horario', async () => {
  const ahora = msDeMadrid('2027-01-20', '12:00');
  const r = (await declararFestivos(db, 'Jecko', [T('2027-01-06', '10:00', '18:00')], deps, ahora))[1];
  assert.equal(r.aceptadas, 0);
  assert.match(r.errores[0].motivo, /se suman solos con tu horario/);
  const b = await bolsaDe(db, { nombre: 'Jecko', ahora });
  assert.ok(b.festivos_declarables.length && b.festivos_declarables.every((f) => f.fecha < '2027-01-01'));
});
