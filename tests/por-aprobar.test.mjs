// Fichar sin conexión sin poder probar que se estaba en el local: «pendiente de aprobar» (22 dic 2026).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'por-aprobar-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';

const { emitirSesionEmpleado, emitirSesionResponsable, emitirTokenQr, initSchema, getCentroCfg } = await import('../api/_tareas-lib.js');
const fichajes = (await import('../api/fichajes.js')).default;
const { horasDelMes, aCsv, lineasSemana, revisarNominas } = await import('../api/_nominas.js');
const { misHoras } = await import('../api/_mis-horas.js');
const { verHoy } = await import('../api/_hoy.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { msDeMadrid } = await import('../api/_reloj.js');

const CM = 'Corte de Manga';
const db = createClient({ url: URL_BD });
const sesionDe = (n, h) => ({ 'x-sesion': emitirSesionEmpleado(n, h) });
const ADMIN = () => ({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') });
const ENCARGADO = () => ({ 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') });
const llamar = async (req) => { const res = respuesta(); await fichajes(req, res); return res; };
let serie = 0;
const fichar = (body, nombre = 'Paola', pin = 'h1') => llamar(peticion({
  method: 'POST', headers: sesionDe(nombre, pin),
  body: { empleado: nombre, centro: CM, tipo: 'entrada', fecha: '2000-01-01', hora: '00:00:00', timestamp: Date.now(), id_cliente: `c-${++serie}`, ...body },
}));
const sinRed = (body, nombre, pin) => fichar({ sin_conexion: true, timestamp: Date.now() - 60_000, ...body }, nombre, pin);
const decidir = (body, headers = ADMIN()) => llamar(peticion({ method: 'PUT', headers, body }));
const fila = async (id) => (await db.execute({ sql: 'SELECT * FROM fichajes WHERE id = ?', args: [id] })).rows[0];
const auditoria = async (tipo, id) => (await db.execute({ sql: 'SELECT * FROM evento_auditoria WHERE tipo_evento = ? AND entidad_id = ?', args: [tipo, String(id)] })).rows;

before(async () => {
  await crearEmpleados(db, [['Paola', 'h1'], ['Cyrus', 'h2'], ['Marta', 'h3']]);
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await llamar(peticion({ headers: ADMIN() })); // crea las tablas
  await getCentroCfg(db, CM);
  // Con la tablet marcada, desde el móvil se exige el código del bar.
  await db.execute({ sql: "UPDATE centros_cfg SET dispositivos_confianza = 'ipad-1' WHERE centro = ?", args: [CM] });
});

test('sin conexión con el código del bar de ese momento: probado, cuenta como siempre', async () => {
  const r = await sinRed({ qr: emitirTokenQr(CM).token, timestamp: Date.now() });
  assert.equal(r.statusCode, 201);
  assert.equal(r.body.por_aprobar, false);
  assert.equal(Number((await fila(r.body.id)).por_aprobar), 0);
});

test('con red, todo igual: ni pendiente ni columna puesta', async () => {
  const r = await fichar({ qr: emitirTokenQr(CM).token }, 'Marta', 'h3');
  assert.equal(r.statusCode, 201);
  assert.equal(Number((await fila(r.body.id)).por_aprobar), 0);
});

test('sin conexión sin código: queda pendiente, cuenta como último estado y el aviso lleva a Hoy', async () => {
  const cuerpo = { id_cliente: 'pend-1', tipo: 'salida', timestamp: Date.now() - 1 }; // llegado_en, siempre después
  const r = await sinRed(cuerpo);
  assert.equal(r.statusCode, 201);
  assert.equal(r.body.por_aprobar, true);
  assert.equal(Number((await fila(r.body.id)).por_aprobar), 1);
  const repe = await sinRed(cuerpo);
  assert.equal(repe.body.por_aprobar, true, 'si se cortó la respuesta, el móvil también se entera');

  const ultimos = await llamar(peticion({ query: { empleado: 'Paola', limit: '1' }, headers: ADMIN() }));
  assert.equal(ultimos.body[0].tipo, 'salida', 'sigue siendo su último fichaje: nadie ficha dos veces');

  const aviso = (await db.execute("SELECT nivel, texto, url FROM avisos_gerencia WHERE tipo = 'sin_conexion' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(aviso.nivel, 'momento');
  assert.match(aviso.texto, /aprobar/i);
  assert.equal(aviso.url, '/hoy.html');
});

test('local sin código: si ni la wifi ni la ubicación lo prueban, pendiente', async () => {
  await db.execute({ sql: "UPDATE centros_cfg SET dispositivos_confianza = '', ips_autorizadas = 'red-del-bar' WHERE centro = ?", args: [CM] });
  const r = await sinRed({ tipo: 'entrada' }, 'Cyrus', 'h2');
  assert.equal(r.body.por_aprobar, true);
  await db.execute({ sql: "UPDATE centros_cfg SET dispositivos_confianza = 'ipad-1', ips_autorizadas = '' WHERE centro = ?", args: [CM] });
});

test('el equipo no ve que lo de un compañero está por aprobar', async () => {
  const r = await llamar(peticion({ query: { centro: CM, desde: String(Date.now() - 86400_000) }, headers: sesionDe('Marta', 'h3') }));
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.filter((f) => f.empleado !== 'Marta').every((f) => f.por_aprobar === undefined));
});

test('Hoy enseña los pendientes de cualquier día, el más antiguo primero, con cuándo llegó y por qué', async () => {
  const h = await verHoy(db);
  assert.equal(h.sinConexion.length, 2);
  const [a, b] = h.sinConexion;
  assert.ok(a.timestamp <= b.timestamp);
  const paola = h.sinConexion.find((x) => x.empleado === 'Paola');
  assert.equal(paola.centro, CM);
  assert.equal(paola.tipo, 'salida');
  assert.ok(paola.llegado_en > paola.timestamp);
  assert.match(paola.por_que, /código/);
  assert.match(h.sinConexion.find((x) => x.empleado === 'Cyrus').por_que, /wifi/);
  assert.ok(h.pendientes >= 2);
  assert.equal((await verHoy(db, Date.now() + 40 * 86400_000)).sinConexion.length, 2, 'no caducan');
});

test('decidir: ni un empleado, ni uno mismo; hace falta motivo para rechazar', async () => {
  const id = (await verHoy(db)).sinConexion.find((x) => x.empleado === 'Paola').id;
  const emp = await decidir({ id, accion: 'aprobar' }, sesionDe('Paola', 'h1'));
  assert.equal(emp.statusCode, 403);
  const propio = await decidir({ id, accion: 'aprobar' }, { ...ENCARGADO(), 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h1') });
  assert.equal(propio.statusCode, 403, 'encargado en su propio móvil: no se aprueba lo suyo');
  assert.equal((await decidir({ id, accion: 'rechazar', motivo: '  ' })).statusCode, 400);
  assert.equal((await decidir({ id, accion: 'otra' })).statusCode, 400);
  assert.equal(Number((await fila(id)).por_aprobar), 1);
});

test('aprobar: cuenta, queda auditado y el segundo recibe «Ya estaba resuelto»', async () => {
  const id = (await verHoy(db)).sinConexion.find((x) => x.empleado === 'Paola').id;
  const r = await decidir({ id, accion: 'aprobar' }, ENCARGADO());
  assert.equal(r.statusCode, 200);
  assert.equal(Number((await fila(id)).por_aprobar), 0);
  assert.equal((await auditoria('FICHAJE_APROBADO', id)).length, 1);
  for (const accion of ['aprobar', 'rechazar']) {
    const otra = await decidir({ id, accion, motivo: 'tarde' });
    assert.equal(otra.statusCode, 409);
    assert.equal(otra.body.error, 'Ya estaba resuelto');
  }
  assert.ok(await fila(id), 'rechazar después de aprobado no borra nada');
});

test('rechazar: se borra, queda auditado con lo que había y se avisa a la persona con el motivo', async () => {
  const id = (await verHoy(db)).sinConexion.find((x) => x.empleado === 'Cyrus').id;
  const r = await decidir({ id, accion: 'rechazar', motivo: 'No estabas en el bar' });
  assert.equal(r.statusCode, 200);
  assert.equal(await fila(id), undefined);
  const [a] = await auditoria('FICHAJE_BORRADO', id);
  const payload = JSON.parse(a.payload);
  assert.equal(payload.fila.empleado, 'Cyrus');
  assert.equal(payload.motivo, 'No estabas en el bar');
  const hecho = await db.execute({ sql: 'SELECT 1 FROM avisos_hechos WHERE clave = ?', args: [`fichaje-rechazado|${id}`] });
  assert.equal(hecho.rows.length, 1);
  assert.equal((await decidir({ id, accion: 'rechazar', motivo: 'x' })).statusCode, 409);
});

test('corregido por gerencia (corrección aprobada o arreglo a mano) ya no está pendiente', async () => {
  const r = await sinRed({ tipo: 'entrada' }, 'Cyrus', 'h2');
  await db.execute({ sql: 'UPDATE fichajes SET corregido = 1 WHERE id = ?', args: [r.body.id] });
  assert.equal((await verHoy(db)).sinConexion.length, 0);
  assert.equal((await decidir({ id: r.body.id, accion: 'rechazar', motivo: 'x' })).statusCode, 409);
  await db.execute('DELETE FROM fichajes');
});

// ── Horas ────────────────────────────────────────────────────────────────
const marca = (nombre, fecha, hora, tipo, { pend = 0, corregido = 0 } = {}) => db.execute({
  sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, por_aprobar, corregido) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  args: [nombre, tipo, fecha, `${hora}:00`, msDeMadrid(fecha, hora), CM, pend, corregido],
});
const AHORA = msDeMadrid('2026-12-07', '12:00');

test('cierre de mes, CSV, «Mis horas», panel y resumen semanal: lo pendiente va aparte', async () => {
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES ('Paola', ?, 'sala', 40, 1)", args: [CM] });
  // Lunes 30 nov a domingo 6 dic para el resumen semanal; el mes es diciembre.
  await marca('Paola', '2026-12-01', '10:00', 'entrada');
  await marca('Paola', '2026-12-01', '16:00', 'salida');                 // 6 h buenas
  await marca('Paola', '2026-12-02', '10:00', 'entrada', { pend: 1 });
  await marca('Paola', '2026-12-02', '16:30', 'salida');                 // 6,5 h: entrada pendiente
  await marca('Paola', '2026-12-03', '10:00', 'entrada');
  await marca('Paola', '2026-12-03', '12:00', 'inicio_descanso', { pend: 1 });
  await marca('Paola', '2026-12-03', '12:30', 'fin_descanso');
  await marca('Paola', '2026-12-03', '14:00', 'salida');                 // 3,5 h: descanso pendiente
  await marca('Paola', '2026-12-04', '10:00', 'entrada', { pend: 1, corregido: 1 });
  await marca('Paola', '2026-12-04', '12:00', 'salida');                 // 2 h: corregido = aprobado
  await marca('Marta', '2026-12-02', '10:00', 'entrada');
  await marca('Marta', '2026-12-02', '14:00', 'salida', { pend: 1 });    // sin contrato y todo pendiente

  const inf = await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: AHORA });
  const paola = inf.filas.find((f) => f.nombre === 'Paola');
  assert.equal(paola.trabajado_h, 8);
  assert.equal(paola.por_aprobar_h, 10);
  assert.equal(paola.por_aprobar_turnos, 2);
  const marta = inf.filas.find((f) => f.nombre === 'Marta');
  assert.equal(marta.trabajado_h, 0);
  assert.equal(marta.por_aprobar_h, 4);

  const csv = aCsv(inf);
  assert.match(csv, /Por aprobar \(no sumadas\): 14 h — Marta 4 h, Paola 10 h/);
  assert.match(csv, /\r\nPaola;Corte de Manga;40;[^;]*;0;8;/);

  const mh = await misHoras(db, { nombre: 'Paola', mes: '2026-12', ahora: AHORA });
  assert.equal(mh.resumen.trabajado_h, 8);
  assert.equal(mh.resumen.por_aprobar_h, 10);
  const dia2 = mh.dias.find((d) => d.fecha === '2026-12-02');
  assert.equal(dia2.minutos, 0);
  assert.equal(dia2.por_aprobar, true);
  assert.equal(dia2.por_aprobar_min, 390);
  assert.equal(mh.dias.find((d) => d.fecha === '2026-12-01').minutos, 360);
  assert.equal(mh.dias.find((d) => d.fecha === '2026-12-04').por_aprobar, false);

  const panel = await llamar(peticion({ headers: ADMIN(), query: { resumen: 'panel', centro: CM,
    desde: String(msDeMadrid('2026-12-02', '07:00')), hasta: String(msDeMadrid('2026-12-03', '07:00')) } }));
  const p = panel.body.dias[0].personas.find((x) => x.nombre === 'Paola');
  assert.equal(p.minutos, 0);
  assert.equal(p.minutos_por_aprobar, 390);

  const semana = await lineasSemana(db, { centro: CM, desde: msDeMadrid('2026-11-30', '00:00'), hasta: msDeMadrid('2026-12-07', '00:00') });
  assert.match(semana.find((l) => l.startsWith('Paola')), /^Paola: 8 h de 40 .*10 h por aprobar/);
  assert.match(semana.find((l) => l.startsWith('Marta')), /4 h por aprobar/);

  const fin = msDeMadrid('2026-12-26', '12:00');
  await revisarNominas(db, fin, { enviarPush: async () => ({ enviados: 1 }) });
  const aviso = (await db.execute("SELECT texto FROM avisos_gerencia WHERE tipo = 'nominas'")).rows[0];
  assert.match(aviso.texto, /14 h por aprobar/);
});

test('rechazar una entrada avisa de que su salida se queda suelta; aprobar sale en el registro de cambios', async () => {
  const { exportarRegistro } = await import('../api/_registro.js');
  const t0 = Date.now() - 6 * 3600_000;
  const ent = await sinRed({ id_cliente: 'suelta-1', tipo: 'entrada', timestamp: t0 }, 'Cyrus', 'h2');
  const sal = await sinRed({ id_cliente: 'suelta-2', tipo: 'salida', timestamp: t0 + 3600_000 }, 'Cyrus', 'h2');
  assert.equal((await decidir({ id: sal.body.id, accion: 'aprobar' })).body.aviso, undefined);
  const r = await decidir({ id: ent.body.id, accion: 'rechazar', motivo: 'No estabas' });
  assert.equal(r.statusCode, 200);
  assert.match(r.body.aviso, /sin entrada/);
  const dia = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(ms);
  const x = await exportarRegistro(db, { desde: dia(t0 - 86400_000), hasta: dia(Date.now()) });
  assert.ok(x.cambios.some((c) => c.startsWith('Cyrus') && c.includes('aprobado (fichado sin conexión)')), x.cambios.join('\n'));
});
