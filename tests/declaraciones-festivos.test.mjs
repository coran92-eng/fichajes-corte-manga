// Declarar horas de festivos de antes de la app: cada uno las justifica día a día y gerencia las revisa.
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
const { cargarFestivosOficiales, bolsaDe, prepararBolsa } = await import('../api/_festivos.js');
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
  await F('entrada', '2026-12-08', '18:00'); await F('salida', '2026-12-09', '02:00'); // ya lo cuenta la app
});

test('cada línea se comprueba: festivo de su local, no contado ya, fechas y horas con sentido', async () => {
  const r = await declarar(JECKO, [
    { tipo: 'trabajado', fecha: '2025-12-25', horas: 8, nota: 'turno de comidas' },
    { tipo: 'trabajado', fecha: '2025-12-24', horas: 8 },
    { tipo: 'trabajado', fecha: '2026-12-08', horas: 8 },
    { tipo: 'devuelto', fecha: '2025-03-10', horas: 8, nota: 'me lo dieron libre' },
    { tipo: 'trabajado', fecha: '2024-12-25', horas: 8 },
    { tipo: 'trabajado', fecha: '2025-12-26', horas: 20 },
  ]);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.aceptadas, 2);
  const err = Object.fromEntries(r.body.errores.map((e) => [e.fecha, e.motivo]));
  assert.match(err['2025-12-24'], /no es festivo/);
  assert.match(err['2026-12-08'], /ya lo cuenta la app/);
  assert.match(err['2024-12-25'], /desde el 1 de enero de 2025/);
  assert.match(err['2025-12-26'], /horas/);
  const aviso = (await db.execute("SELECT nivel, titulo FROM avisos_gerencia WHERE tipo = 'festivos_declarados'")).rows;
  assert.equal(aviso.length, 1);
  assert.match(aviso[0].titulo, /Jecko/);
  const dup = await declarar(JECKO, [{ tipo: 'trabajado', fecha: '2025-12-25', horas: 8 }]);
  assert.match(dup.body.errores[0].motivo, /ya lo has declarado/);
});

test('lo declarado no cuenta hasta que gerencia lo revisa; «Hoy» lo enseña', async () => {
  const b = await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA });
  assert.equal(b.saldo_h, 8, 'solo el festivo fichado');
  assert.equal(b.declaraciones.filter((d) => d.estado === 'pendiente').length, 2);
  assert.ok(b.declaraciones.every((d) => 'fichado_h' in d && 'horario_h' in d), 'con lo que dicen los fichajes y el horario de ese día, para comprobarlo');
  const hoy = await verHoy(db, AHORA);
  assert.deepEqual(hoy.declaraciones.map((x) => [x.empleado, x.lineas]), [['Jecko', 2]]);
});

test('gerencia aprueba (pudiendo cambiar las horas) o rechaza; entra en la bolsa y se avisa', async () => {
  const b = await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA });
  const navidad = b.declaraciones.find((d) => d.fecha === '2025-12-25');
  const devuelto = b.declaraciones.find((d) => d.fecha === '2025-03-10');
  assert.equal((await llamar(JECKO, { method: 'POST', query: { accion: 'revisar' }, body: { id: navidad.id, aprobar: true } })).statusCode, 403);
  assert.equal((await llamar(ENC, { method: 'POST', query: { accion: 'revisar' }, body: { id: navidad.id, aprobar: true } })).statusCode, 403);
  assert.equal((await llamar(ADMIN, { method: 'POST', query: { accion: 'revisar' }, body: { id: navidad.id, aprobar: true, horas: 7, nota: 'fueron 7' } })).statusCode, 200);
  assert.equal((await llamar(ADMIN, { method: 'POST', query: { accion: 'revisar' }, body: { id: devuelto.id, aprobar: true } })).statusCode, 200);
  const despues = await bolsaDe(db, { nombre: 'Jecko', ahora: AHORA });
  assert.deepEqual(despues.movimientos.filter((m) => m.tipo.startsWith('declarado')).map((m) => [m.fecha, m.tipo, m.horas]),
    [['2025-03-10', 'declarado_devuelto', -8], ['2025-12-25', 'declarado', 7]]);
  assert.equal(despues.saldo_h, 7);
  assert.ok(push.some((p) => p.a.includes('Jecko') && /festivos/i.test(p.titulo)));
  assert.equal((await verHoy(db, AHORA)).declaraciones.length, 0);
});

test('si gerencia ya metió un saldo de partida, no se puede declarar lo que ese saldo ya cubre', async () => {
  await llamar(ADMIN, { method: 'PUT', query: { accion: 'inicio' }, body: { empleado: 'Paola', inicio: '2026-11-03', saldo_inicial_h: 96 } });
  const r = await declarar(PAOLA, [{ tipo: 'trabajado', fecha: '2025-12-25', horas: 8 }]);
  assert.match(r.body.errores[0].motivo, /saldo de partida/);
});

test('cada uno declara solo lo suyo y ve qué festivos puede declarar', async () => {
  const r = await llamar(JECKO, { query: { nombre: 'Jecko' } });
  assert.ok(r.body.festivos_declarables.some((f) => f.fecha === '2025-06-09'), 'la Segunda Pascua de 2025 en Barcelona');
  assert.ok(!r.body.festivos_declarables.some((f) => f.fecha === '2026-12-08'), 'no el que ya cuenta la app');
  assert.ok(!r.body.festivos_declarables.some((f) => f.fecha === '2025-12-25'), 'ni el ya declarado');
  const ajeno = await llamar(ADMIN, { method: 'POST', query: { accion: 'declarar' }, body: { lineas: [{ tipo: 'trabajado', fecha: '2025-12-26', horas: 8 }] } });
  assert.equal(ajeno.statusCode, 403, 'se declara con el PIN de cada uno');
});
