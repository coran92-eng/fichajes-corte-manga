// Notas del turno, tareas y caja: nada sin saber quién pide, y nadie actúa en nombre de otro.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'operativa-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
delete process.env.TELEGRAM_BOT_TOKEN;

const L = await import('../api/_tareas-lib.js');
const notas = (await import('../api/turno-notas.js')).default;
const tareas = (await import('../api/tareas.js')).default;
const caja = (await import('../api/caja.js')).default;
const fichajes = (await import('../api/fichajes.js')).default;

const CM = 'Corte de Manga';
const db = createClient({ url: URL_BD });
const gerencia = () => ({ 'x-auth-token': L.emitirSesionResponsable('ADMIN', 'adm') });
const encargado = () => ({ 'x-auth-token': L.emitirSesionResponsable('ENCARGADO', 'enc') });
const paolaHash = L.hashPin('Paola', '111111');
const paola = () => ({ 'x-sesion-empleado': L.emitirSesionEmpleado('Paola', paolaHash) });
const ipad = () => ({ 'x-device-id': 'ipad-cm' });
const ROLES = [['empleado', paola], ['iPad', ipad], ['encargado', encargado], ['gerencia', gerencia]];
const llamar = async (h, req) => { const res = respuesta(); await h(peticion(req), res); return res; };
const FOTO = 'data:image/jpeg;base64,' + Buffer.from('foto').toString('base64');

let notaEquipo, notaGerencia, averia, instancia;

before(async () => {
  await crearEmpleados(db, [['Paola', paolaHash], ['Albert', L.hashPin('Albert', '222222')], ['Nuevo', '']]);
  await L.initSchema(db);
  await llamar(fichajes, { headers: gerencia() });   // crea su tabla
  await db.execute({ sql: "INSERT INTO centros_cfg (centro, dispositivos_confianza) VALUES (?, 'ipad-cm')", args: [CM] });
  await llamar(tareas, { method: 'POST', query: { modulo: 'plantillas', accion: 'seed' }, body: { centro: CM }, headers: gerencia() });
  const lista = await llamar(tareas, { query: { centro: CM }, headers: gerencia() });
  assert.ok(lista.body.tareas, JSON.stringify(lista.body));
  instancia = lista.body.tareas.find((t) => t.tipo_evidencia === 'CHECK').id;
  const crear = async (body) => Number((await llamar(notas, { method: 'POST', body: { centro: CM, ...body }, headers: gerencia() })).body.id);
  notaEquipo = await crear({ tipo: 'nota', texto: 'del equipo', autor: 'Paola', foto_b64: FOTO });
  notaGerencia = await crear({ tipo: 'nota', texto: 'solo gerencia', autor: 'Sistema', foto_b64: FOTO });
  averia = await crear({ tipo: 'incidencia', texto: 'nevera', autor: 'Albert' });
  await db.execute({ sql: "UPDATE turno_notas SET visibilidad = 'gerencia' WHERE id = ?", args: [notaGerencia] });
});

// ── notas del turno ──────────────────────────────────────────
test('notas: sin identidad no se lee, ni la foto, ni se crea, ni se resuelve', async () => {
  assert.equal((await llamar(notas, { query: { centro: CM } })).statusCode, 401);
  assert.equal((await llamar(notas, { query: { foto: notaEquipo } })).statusCode, 401);
  assert.equal((await llamar(notas, { method: 'POST', body: { centro: CM, texto: 'x', autor: 'Albert' } })).statusCode, 401);
  for (const body of [{ id: averia, estado: 'resuelta' }, { id: notaEquipo, accion: 'visto', empleado: 'Albert' }]) {
    assert.equal((await llamar(notas, { method: 'PUT', body })).statusCode, 401);
  }
});

test('notas: cada rol lee lo suyo y ve las fotos que puede', async () => {
  for (const [rol, h] of ROLES) {
    const jefe = rol === 'encargado' || rol === 'gerencia';
    const r = await llamar(notas, { query: { centro: CM }, headers: h() });
    assert.equal(r.statusCode, 200, rol);
    assert.equal(r.body.notas.some((n) => n.texto === 'solo gerencia'), jefe, rol);
    assert.equal((await llamar(notas, { query: { foto: notaEquipo }, headers: h() })).statusCode, 200, rol);
    assert.equal((await llamar(notas, { query: { foto: notaGerencia }, headers: h() })).statusCode, jefe ? 200 : 404, rol);
  }
});

test('notas: el autor sale de la sesión; desde el iPad tiene que existir', async () => {
  const autorDe = async (id) => (await db.execute({ sql: 'SELECT autor FROM turno_notas WHERE id = ?', args: [id] })).rows[0].autor;
  const r = await llamar(notas, { method: 'POST', body: { centro: CM, texto: 'hola', autor: 'Albert' }, headers: paola() });
  assert.equal(r.statusCode, 201);
  assert.equal(await autorDe(r.body.id), 'Paola');
  const i = await llamar(notas, { method: 'POST', body: { centro: CM, texto: 'hola', autor: 'albert' }, headers: ipad() });
  assert.equal(i.statusCode, 201);
  assert.equal(await autorDe(i.body.id), 'Albert');
  assert.equal((await llamar(notas, { method: 'POST', body: { centro: CM, texto: 'hola', autor: 'Gerencia' }, headers: ipad() })).statusCode, 422);
});

test('notas: resolver y marcar leído, como en la pantalla', async () => {
  const fila = async () => (await db.execute({ sql: 'SELECT estado, resuelto_por FROM turno_notas WHERE id = ?', args: [averia] })).rows[0];
  assert.equal((await llamar(notas, { method: 'PUT', body: { id: averia, estado: 'en_curso', empleado: '' }, headers: ipad() })).statusCode, 200);
  assert.equal((await llamar(notas, { method: 'PUT', body: { id: averia, estado: 'resuelta', empleado: 'Nadie' }, headers: ipad() })).statusCode, 422);
  assert.equal((await llamar(notas, { method: 'PUT', body: { id: averia, estado: 'resuelta', empleado: 'Albert' }, headers: paola() })).statusCode, 200);
  assert.equal((await fila()).resuelto_por, 'Paola');
  assert.equal((await llamar(notas, { method: 'PUT', body: { id: averia, estado: 'resuelta', empleado: 'Gerencia' }, headers: gerencia() })).statusCode, 200);
  assert.equal((await fila()).resuelto_por, 'Gerencia');

  assert.equal((await llamar(notas, { method: 'PUT', body: { id: notaEquipo, accion: 'visto', empleado: 'Albert' }, headers: paola() })).statusCode, 200);
  const v = await db.execute({ sql: 'SELECT empleado FROM turno_notas_vistos WHERE nota_id = ?', args: [notaEquipo] });
  assert.deepEqual(v.rows.map((x) => x.empleado), ['Paola']);
  assert.equal((await llamar(notas, { method: 'PUT', body: { id: notaGerencia, accion: 'visto' }, headers: paola() })).statusCode, 404);
});

// ── tareas ───────────────────────────────────────────────────
test('tareas: la lista pide identidad y la ven los cuatro roles', async () => {
  assert.equal((await llamar(tareas, { query: { centro: CM } })).statusCode, 401);
  for (const [rol, h] of ROLES) assert.equal((await llamar(tareas, { query: { centro: CM }, headers: h() })).statusCode, 200, rol);
});

test('tareas: resumen, plantillas y fotos, solo encargado y gerencia', async () => {
  const consultas = [
    { resumen: 'semana', centro: CM, desde: '2026-01-01' },
    { modulo: 'plantillas', centro: CM },
    { recurso: 'evidencias', centro: CM, desde: '2026-01-01' },
  ];
  for (const query of consultas) {
    assert.ok([401, 403].includes((await llamar(tareas, { query })).statusCode), JSON.stringify(query));
    for (const h of [paola, ipad]) assert.equal((await llamar(tareas, { query, headers: h() })).statusCode, 403, JSON.stringify(query));
    for (const h of [encargado, gerencia]) assert.equal((await llamar(tareas, { query, headers: h() })).statusCode, 200, JSON.stringify(query));
  }
});

test('tareas: salida con pendientes pide identidad y el nombre sale de la sesión', async () => {
  const enviar = (headers) => llamar(tareas, { method: 'POST', query: { accion: 'evento-salida' }, body: { empleado: 'Albert', centro: CM, pendientes: [] }, headers });
  assert.equal((await enviar({})).statusCode, 401);
  assert.equal((await enviar(paola())).statusCode, 200);
  const r = await db.execute("SELECT empleado FROM evento_auditoria WHERE tipo_evento = 'SALIDA_CON_TAREAS_PENDIENTES' ORDER BY id DESC LIMIT 1");
  assert.equal(r.rows[0].empleado, 'Paola');
});

// ── sin PIN y tope de intentos ───────────────────────────────
const completar = (empleado, extra = {}, headers = ipad()) => llamar(tareas, {
  method: 'POST', query: { accion: 'completar' }, body: { instancia_id: instancia, empleado, ...extra }, headers,
});
const abrir = (empleado, extra = {}, headers = ipad(), turno = 'manana') => llamar(caja, {
  method: 'POST', query: { accion: 'crear-apertura' }, body: { empleado, turno, centro: CM, ...extra }, headers,
});

test('sin PIN: nadie actúa en su nombre desde el iPad; con sesión de gerencia sí', async () => {
  for (const r of [await completar('Nuevo'), await completar('Nuevo', { pin: '000000' }), await abrir('Nuevo', { pin: '000000' })]) {
    assert.equal(r.statusCode, 403);
    assert.equal(r.body.error, 'Pide a gerencia tu PIN para poder hacer esto.');
  }
  assert.equal((await completar('Nuevo', {}, encargado())).statusCode, 200);
});

test('PIN: el tope de cinco intentos por aparato vale en tareas y en caja', async () => {
  const h = () => ({ 'x-device-id': 'ladron', 'x-forwarded-for': '9.9.9.9' });
  for (let i = 0; i < 5; i++) await (i % 2 ? completar : abrir)('Albert', { pin: '000000' }, h());
  for (const r of [await completar('Albert', { pin: '222222' }, h()), await abrir('Albert', { pin: '222222' }, h())]) {
    assert.match(r.body.error, /Demasiados intentos/);
  }
});

// ── caja ─────────────────────────────────────────────────────
test('caja: el turno activo pide identidad', async () => {
  const query = { accion: 'activo', centro: CM, empleado: 'Paola' };
  assert.equal((await llamar(caja, { query })).statusCode, 401);
  for (const [rol, h] of ROLES) assert.equal((await llamar(caja, { query, headers: h() })).statusCode, 200, rol);
});

test('caja: repetir la apertura no crea la de mañana', async () => {
  await db.execute({ sql: "INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro) VALUES ('Paola', 'entrada', '2026-12-22', '10:00:00', ?, ?)", args: [Date.now() - 1000, CM] });
  const uno = await abrir('Paola', { pin: '111111' }, paola());
  assert.equal(uno.statusCode, 201);
  const dos = await abrir('Paola', { pin: '111111' }, paola());
  assert.equal(dos.statusCode, 201);
  assert.equal(dos.body.id, uno.body.id);
  assert.equal((await abrir('Albert', { pin: '222222' }, gerencia())).statusCode, 403);   // sin turno fichado
  assert.equal(Number((await db.execute('SELECT COUNT(*) AS n FROM caja_turnos')).rows[0].n), 1);

  await db.execute("UPDATE caja_turnos SET estado = 'cerrado'");
  assert.equal((await abrir('Paola', { pin: '111111' }, paola())).statusCode, 409);
  assert.equal(Number((await db.execute('SELECT COUNT(*) AS n FROM caja_turnos')).rows[0].n), 1);
});

test('tareas: gerencia crea una plantilla desde cero (daba siempre error 500)', async () => {
  const r = await llamar(tareas, { method: 'POST', query: { modulo: 'plantillas' }, headers: gerencia(),
    body: { centro: CM, nombre: 'Limpiar la plancha', bloque: 'CIERRE', rol_responsable: 'COCINA', ventana_inicio: '22:00', ventana_fin: '23:30', tipo_evidencia: 'CHECK' } });
  assert.ok([200, 201].includes(r.statusCode), JSON.stringify(r.body));
  const lista = await llamar(tareas, { query: { modulo: 'plantillas', centro: CM }, headers: gerencia() });
  assert.match(JSON.stringify(lista.body), /Limpiar la plancha/);
});
