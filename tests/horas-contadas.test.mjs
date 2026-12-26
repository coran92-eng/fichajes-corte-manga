// Las horas que cuentan son las del horario, no las fichadas (Coran, 22 dic 2026), y lo que no cuadra se avisa.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, crearEmpleados, peticion, respuesta } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { initSchema, emitirSesionResponsable, emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { prepararAvisos } = await import('../api/_avisos.js');
const { msDeMadrid } = await import('../api/_reloj.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { horasDelMes, minutosTrabajadosDe } = await import('../api/_nominas.js');
const { diasContados, diasPorRevisar } = await import('../api/_horas-contadas.js');
const { misHoras } = await import('../api/_mis-horas.js');
const { bolsaDe, prepararBolsa, cargarFestivosOficiales } = await import('../api/_festivos.js');
const { horasDePropinas } = await import('../api/_propinas.js');
const { registroDeJornada } = await import('../api/_registro.js');
const { verHoy } = await import('../api/_hoy.js');

const db = baseDePrueba();
const CM = 'Corte de Manga', SB = 'La Sastreria BCN';
const AHORA = msDeMadrid('2026-12-21', '12:00');
const ADMIN = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
const NIKO = { 'x-sesion-empleado': emitirSesionEmpleado('Niko', 'h1') };
const push = [];
const deps = { ahora: () => AHORA, enviarPush: async (_db, a, c) => { push.push({ a, ...c }); return { enviados: 1 }; }, avisarTelegram: async () => {} };
const horas = async (headers, { method = 'GET', query = {}, body = {} } = {}) => {
  const res = respuesta();
  await atenderModulo(db, peticion({ method, query: { modulo: 'horas', ...query }, body, headers }), res, deps);
  return res;
};
const F = async (emp, fecha, de, a, { centro = CM, dia = fecha, porAprobar = 0 } = {}) => {
  const uno = (tipo, f, h) => db.execute({ sql: 'INSERT INTO fichajes (empleado, tipo, fecha, hora, timestamp, centro, por_aprobar) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [emp, tipo, f, h, msDeMadrid(f, h), centro, porAprobar] });
  if (de) await uno('entrada', fecha, de);
  if (a) await uno('salida', dia, a);
};
const H = (emp, fecha, e, s, estado = 'validado', centro = CM) => db.execute({
  sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, 'x', ?, 1)", args: [emp, centro, fecha, e, s, estado],
});
const dia = async (emp, fecha, ahora = AHORA) => (await diasContados(db, { desde: fecha, hasta: fecha, nombre: emp, ahora })).get(emp.toLowerCase())?.dias.get(fecha);

before(async () => {
  await crearEmpleados(db, [['Niko', 'h1'], ['Carlos', 'h2'], ['Paola R.', 'h3']]);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre = 'Paola R.'", args: [SB] });
  await initSchema(db);
  await prepararEsquemaHorarios(db);
  await prepararAvisos(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT NOT NULL, tipo TEXT NOT NULL, fecha TEXT NOT NULL,
    hora TEXT NOT NULL, timestamp INTEGER NOT NULL, centro TEXT NOT NULL DEFAULT '', corregido INTEGER NOT NULL DEFAULT 0, por_aprobar INTEGER NOT NULL DEFAULT 0)`);
  for (const [n, h, c = CM] of [['Niko', 40], ['Carlos', 40], ['Paola R.', 20, SB]]) {
    await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES (?, ?, 'sala', ?, 1)", args: [n, c, h] });
  }
  await prepararBolsa(db);
  await cargarFestivosOficiales(db);

  await H('Niko', '2026-11-30', '08:00', '16:00'); await F('Niko', '2026-11-30', '08:00', '16:15');   // aún noviembre
  await H('Niko', '2026-12-01', '08:00', '16:00'); await F('Niko', '2026-12-01', '07:58', '16:15');
  await H('Niko', '2026-12-02', '08:00', '16:00');                                                    // no fichó nada
  await H('Niko', '2026-12-03', '08:00', '16:00'); await F('Niko', '2026-12-03', '08:00', '18:00');   // se quedó dos horas más
  await F('Niko', '2026-12-04', '10:00', '14:00');                                                    // libraba y vino
  await H('Niko', '2026-12-05', '17:00', '01:00'); await F('Niko', '2026-12-06', '00:10', '01:05');   // fichó la entrada pasada la medianoche
  await H('Niko', '2026-12-08', '17:00', '01:00'); await F('Niko', '2026-12-08', '17:05', '01:20', { dia: '2026-12-09' });   // festivo
  await H('Niko', '2026-12-10', '08:00', '16:00', 'pendiente');                                       // sin publicar: no cuenta
  await H('Niko', '2026-12-11', '08:00', '16:00'); await F('Niko', '2026-12-11', '08:00', null);      // no fichó la salida
  await H('Niko', '2026-12-21', '08:00', '16:00'); await F('Niko', '2026-12-21', '08:00', null);      // hoy, en marcha
  await H('Carlos', '2026-12-09', '08:00', '16:00');
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Carlos', '2026-12-09', '2026-12-10', 'baja')");
  await F('Paola R.', '2026-12-02', '09:00', '13:00', { centro: SB });                                // sin horario fijo
});

test('cuenta el turno aunque fiche un poco antes o después', async () => {
  const d = await dia('Niko', '2026-12-01');
  assert.deepEqual([d.min, d.por, d.tipo, d.fichado], [480, 'horario', '', '07:58–16:15']);
});

test('se le olvidó fichar: cuenta el turno y se avisa', async () => {
  const d = await dia('Niko', '2026-12-02');
  assert.deepEqual([d.min, d.tipo], [480, 'sin_fichar']);
});

test('30 minutos o más de diferencia: cuenta el turno y se avisa', async () => {
  const d = await dia('Niko', '2026-12-03');
  assert.deepEqual([d.min, d.bruto_min, d.tipo], [480, 600, 'diferencia']);
});

test('fichó sin tener turno: no suma hasta que gerencia lo decida', async () => {
  const d = await dia('Niko', '2026-12-04');
  assert.deepEqual([d.min, d.tipo], [0, 'sin_turno']);
});

test('la entrada fichada pasada la medianoche es del turno de la víspera', async () => {
  const d = await dia('Niko', '2026-12-05');
  assert.equal(d.min, 480);
  assert.deepEqual([d.tipo, d.fichado], ['diferencia', '00:10–01:05'], 'un aviso, no dos: ni «sin fichar» el 5 ni «sin turno» el 6');
  assert.equal(await dia('Niko', '2026-12-06'), undefined);
});

test('sin publicar, de baja o en marcha no cuentan; sin salida, cuenta el turno', async () => {
  assert.equal(await dia('Niko', '2026-12-10'), undefined);
  const baja = await dia('Carlos', '2026-12-09');
  assert.deepEqual([baja.min, baja.tipo], [0, '']);
  const hoy = await dia('Niko', '2026-12-21');
  assert.deepEqual([hoy.min, hoy.en_marcha, hoy.tipo], [0, true, '']);
  assert.equal((await dia('Niko', '2026-12-21', msDeMadrid('2026-12-21', '16:01'))).min, 480, 'en cuanto acaba');
  const abierto = await dia('Niko', '2026-12-11');
  assert.deepEqual([abierto.min, abierto.tipo], [480, ''], 'ya sale en «Turnos sin cerrar»');
});

test('hasta noviembre, y quien no trabaja con horario: lo fichado, como siempre', async () => {
  assert.equal((await dia('Niko', '2026-11-30')).min, 495);
  assert.deepEqual([(await dia('Paola R.', '2026-12-02')).min, (await dia('Paola R.', '2026-12-02')).tipo], [240, '']);
});

test('una semana sin turnos en un local que publica: lo fichado no suma solo', async () => {
  await H('Carlos', '2026-12-17', '08:00', '16:00');            // la semana del 14 está publicada, pero Niko no sale
  await F('Niko', '2026-12-16', '10:00', '14:00');
  const d = await dia('Niko', '2026-12-16');
  assert.deepEqual([d.min, d.tipo], [0, 'sin_turno']);
});

test('nóminas, Mis horas, el bot y la bolsa dicen lo mismo; el registro legal, lo fichado', async () => {
  const f = (await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: AHORA })).filas.find((x) => x.nombre === 'Niko');
  assert.equal(f.trabajado_h, 48, 'seis turnos de 8 h: 1, 2, 3, 5, 8 y 11');
  assert.equal(f.turnos_abiertos, 1);
  const m = await misHoras(db, { nombre: 'Niko', mes: '2026-12', ahora: AHORA });
  assert.equal(m.resumen.trabajado_h, 48);
  assert.equal(m.dias.reduce((n, d) => n + d.minutos, 0), 48 * 60, 'los días suman lo mismo que el total');
  assert.equal(await minutosTrabajadosDe(db, { nombre: 'Niko', desde: msDeMadrid('2026-12-01', '00:00'), hasta: AHORA + 1, ahora: AHORA }), 48 * 60);
  const b = await bolsaDe(db, { nombre: 'Niko', ahora: AHORA });
  assert.deepEqual(b.movimientos.filter((x) => x.tipo === 'festivo'), [], 'la Inmaculada de 2026 cuenta para el mes, pero a la bolsa solo va si él la declara');
  const reg = await registroDeJornada(db, { empleado: 'Niko', desde: '2026-12-01', hasta: '2026-12-03' });
  assert.deepEqual(reg.dias.map((d) => [d.fecha, d.minutos]), [['2026-12-01', 497], ['2026-12-03', 600]], 'el registro de jornada no cambia: es lo fichado de verdad');
});

test('«Hoy»: gerencia ve los de la última semana; el encargado, no', async () => {
  const h = await verHoy(db, AHORA, { gerencia: true });
  assert.deepEqual(h.horasRaras.map((d) => [d.empleado, d.fecha, d.tipo]), [['Carlos', '2026-12-17', 'sin_fichar'], ['Niko', '2026-12-16', 'sin_turno']]);
  assert.equal((await verHoy(db, AHORA)).horasRaras.length, 0);
  assert.equal((await horas(ENC, { query: { mes: '2026-12', centro: CM } })).statusCode, 403);
  assert.equal((await horas(NIKO, { method: 'POST', body: { empleado: 'Niko', fecha: '2026-12-04', minutos: 240 } })).statusCode, 403);
  const mes = (await horas(ADMIN, { query: { mes: '2026-12', centro: CM } })).body.dias;
  assert.deepEqual(mes.map((d) => d.fecha), ['2026-12-17', '2026-12-16', '2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02']);
});

test('gerencia decide: no vino, cuenta lo fichado, o vale el horario; y se puede deshacer', async () => {
  const pon = (fecha, minutos, nota = '') => horas(ADMIN, { method: 'POST', body: { empleado: 'Niko', fecha, minutos, nota } });
  assert.equal((await pon('2026-12-02', 0, 'estaba malo')).statusCode, 200);
  assert.equal((await pon('2026-12-03', null)).statusCode, 200);
  assert.equal((await pon('2026-12-04', 240)).statusCode, 200);
  assert.equal((await pon('2026-12-05', null)).statusCode, 200);
  assert.deepEqual([(await dia('Niko', '2026-12-02')).min, (await dia('Niko', '2026-12-03')).min, (await dia('Niko', '2026-12-04')).min], [0, 480, 240]);
  const f = (await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: AHORA })).filas.find((x) => x.nombre === 'Niko');
  assert.equal(f.trabajado_h, 44, '48 − 8 que no vino + 4 que vino librando');
  assert.deepEqual((await diasPorRevisar(db, { desde: '2026-12-01', hasta: '2026-12-07', ahora: AHORA })).map((d) => d.fecha), [], 'ya no están pendientes');
  // La persona se entera de lo que cambia, y de por qué; de lo que se queda igual, no.
  assert.deepEqual(push.filter((p) => p.a.includes('Niko')).map((p) => p.titulo), ['Tus horas del 02/12', 'Tus horas del 04/12']);
  assert.match(push[0].cuerpo, /Cuentan 0 h en vez de 8 h\. estaba malo\./);
  // Las propinas se reparten por horas: quien no vino no entra, y quien vino sin turno sí.
  const p = await horasDePropinas(db, { centro: CM, desde: '2026-12-02', hasta: '2026-12-04' });
  assert.deepEqual(p.personas.map((x) => [x.empleado, x.minutos]), [['Niko', 720]]);
  const auditados = await db.execute("SELECT payload FROM evento_auditoria WHERE tipo_evento = 'HORAS_AJUSTADAS' ORDER BY id");
  assert.equal(auditados.rows.length, 4);
  assert.equal(JSON.parse(auditados.rows[0].payload).antes_min, 480);
  assert.equal((await horas(ADMIN, { method: 'DELETE', query: { empleado: 'Niko', fecha: '2026-12-02' } })).statusCode, 200);
  assert.equal((await dia('Niko', '2026-12-02')).min, 480);
});

test('una semana por encima del contrato cuenta lo decidido por gerencia', async () => {
  for (const d of ['14', '15', '18', '19', '20']) await H('Carlos', `2026-12-${d}`, '08:00', '16:00');   // con el 17: 48 h de 40
  const fila = async () => (await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: AHORA })).filas.find((x) => x.nombre === 'Carlos');
  assert.equal((await fila()).por_encima_h, 8);
  await horas(ADMIN, { method: 'POST', body: { empleado: 'Carlos', fecha: '2026-12-20', minutos: 180 } });
  assert.equal((await fila()).por_encima_h, 3, '43 h: las 3 de más se pagan');
  const b = await bolsaDe(db, { nombre: 'Carlos', ahora: AHORA });
  assert.equal(b.saldo_h, 0, 'lo que pasa del contrato no va a la bolsa: no era festivo');
});

test('no se decide un día vacío, futuro o de antes de diciembre, ni horas imposibles', async () => {
  const pon = async (fecha, minutos) => (await horas(ADMIN, { method: 'POST', body: { empleado: 'Niko', fecha, minutos } })).statusCode;
  assert.deepEqual([await pon('2026-12-07', 60), await pon('2026-12-30', 60), await pon('2026-11-30', 60), await pon('2026-12-01', 2000), await pon('ayer', 60)], [404, 400, 400, 400, 400]);
});

test('sin conexión y por aprobar: con turno cuenta el turno; sin turno, sigue apartado', async () => {
  await F('Carlos', '2026-12-18', '08:00', '16:00', { porAprobar: 1 });
  assert.deepEqual([(await dia('Carlos', '2026-12-18')).min, (await dia('Carlos', '2026-12-18')).tipo], [480, '']);
  await F('Carlos', '2026-12-16', '08:00', '12:00', { porAprobar: 1 });
  assert.equal((await dia('Carlos', '2026-12-16')).min, 0);
  const f = (await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: AHORA })).filas.find((x) => x.nombre === 'Carlos');
  assert.equal(f.por_aprobar_h, 4);
});

test('gerencia elige de qué festivo sale una compensación; si no, del más antiguo', async () => {
  for (const [f, h] of [['2026-09-24', 4], ['2026-10-12', 8], ['2026-12-08', 8]]) {
    await db.execute({ sql: "INSERT INTO festivos_declaraciones (empleado, fecha, tipo, horas, horas_aprobadas, estado, creado_en) VALUES ('Niko', ?, 'trabajado', ?, ?, 'aprobada', 1)", args: [f, h, h] });
  }
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Niko', '2026-12-14', '2026-12-14', 'compensacion')");
  const ver = async () => (await bolsaDe(db, { nombre: 'Niko', ahora: AHORA })).festivos_generados.map((g) => [g.fecha, g.horas, g.queda_h]);
  assert.deepEqual(await ver(), [['2026-09-24', 4, 0], ['2026-10-12', 8, 4], ['2026-12-08', 8, 8]], '8 h: las 4 de la Mercè y 4 del 12 de octubre');
  const elige = async (headers, origen) => {
    const res = respuesta();
    await atenderModulo(db, peticion({ method: 'POST', query: { modulo: 'festivos', accion: 'origen' }, body: { empleado: 'Niko', fecha: '2026-12-14', origen }, headers }), res, deps);
    return res.statusCode;
  };
  assert.equal(await elige(NIKO, '2026-12-08'), 403);
  assert.equal(await elige(ADMIN, '2025-01-01'), 400);
  assert.equal(await elige(ADMIN, '2026-12-08'), 200);
  assert.deepEqual(await ver(), [['2026-09-24', 4, 4], ['2026-10-12', 8, 8], ['2026-12-08', 8, 0]]);
  assert.equal(await elige(ADMIN, ''), 200);
  assert.deepEqual((await ver())[0], ['2026-09-24', 4, 0]);
});

test('ha recuperado más de lo que generó: se dice cuánto no tiene festivo detrás', async () => {
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Carlos', '2026-12-11', '2026-12-11', 'compensacion')");
  const b = await bolsaDe(db, { nombre: 'Carlos', ahora: AHORA });
  assert.equal(b.sin_origen_h, 8);
  assert.equal(b.saldo_h, -8);
});

// ── Lo que encontró la revisión aparte (22 dic 2026) ──
test('publicar un horario futuro no cambia lo que ya trabajó sin horario', async () => {
  await crearEmpleados(db, [['Nueva', 'h9']]);
  await F('Nueva', '2026-12-09', '10:00', '18:00');
  assert.equal((await dia('Nueva', '2026-12-09')).min, 480);
  await H('Nueva', '2026-12-28', '10:00', '18:00');
  assert.deepEqual([(await dia('Nueva', '2026-12-09')).min, (await dia('Nueva', '2026-12-09')).tipo], [480, '']);
});

test('un día cuenta lo mismo mirado solo o dentro del mes', async () => {
  await crearEmpleados(db, [['Suelto', 'h8']]);
  await H('Suelto', '2026-12-08', '08:00', '16:00');
  await H('Carlos', '2027-01-12', '08:00', '16:00');
  await F('Suelto', '2027-01-11', '08:00', '16:00');
  const ahora = msDeMadrid('2027-02-02', '09:00');
  const solo = (await diasContados(db, { desde: '2027-01-11', hasta: '2027-01-11', ahora })).get('suelto').dias.get('2027-01-11');
  const mes = (await diasContados(db, { desde: '2026-12-01', hasta: '2027-01-31', ahora })).get('suelto').dias.get('2027-01-11');
  assert.deepEqual([solo.min, solo.tipo], [mes.min, mes.tipo]);
});

test('cada vez que cambian sus horas se le avisa, también al deshacer', async () => {
  const mios = () => push.filter((p) => p.a.includes('Niko') && p.titulo === 'Tus horas del 08/12').map((p) => p.cuerpo.match(/Cuentan [\d,]+ h en vez de [\d,]+ h/)[0]);
  const reloj = { t: AHORA };
  const llamar = async (method, extra) => {
    const res = respuesta();
    reloj.t += 60_000;
    await atenderModulo(db, peticion({ method, query: { modulo: 'horas', empleado: 'Niko', fecha: '2026-12-08' }, body: { empleado: 'Niko', fecha: '2026-12-08', ...extra }, headers: ADMIN }), res, { ...deps, ahora: () => reloj.t });
    return res.statusCode;
  };
  assert.deepEqual([await llamar('POST', { minutos: 0 }), await llamar('POST', { minutos: null }), await llamar('POST', { minutos: 0 }), await llamar('DELETE')], [200, 200, 200, 200]);
  assert.deepEqual(mios(), ['Cuentan 0 h en vez de 8 h', 'Cuentan 8 h en vez de 0 h', 'Cuentan 0 h en vez de 8 h', 'Cuentan 8 h en vez de 0 h']);
});

test('«vale el horario» no se acepta en un día sin turno', async () => {
  const r = await horas(ADMIN, { method: 'POST', body: { empleado: 'Niko', fecha: '2026-12-16', minutos: null } });
  assert.equal(r.statusCode, 400);
  assert.match(r.body.error, /no tenía turno/);
});

test('un turno que quedó puesto en un día de baja no infla las horas por encima del contrato', async () => {
  await crearEmpleados(db, [['Malo', 'h7']]);
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, activo) VALUES ('Malo', ?, 'sala', 40, 1)", args: [CM] });
  for (const d of ['07', '08', '09', '10', '11']) await H('Malo', `2026-12-${d}`, '08:00', '16:00');
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Malo', '2026-12-09', '2026-12-11', 'baja')");
  const f = (await horasDelMes(db, { mes: '2026-12', centro: CM, ahora: AHORA })).filas.find((x) => x.nombre === 'Malo');
  assert.deepEqual([f.trabajado_h, f.por_encima_h], [16, 0]);
});
