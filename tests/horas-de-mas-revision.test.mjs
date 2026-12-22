// Fallos de la revisión de «horas de más» (22 dic 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { baseDePrueba, respuesta, peticion, crearEmpleados } from './ayuda.mjs';

process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.ADMIN_PASSWORD = 'adm';

const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { emitirSesionEmpleado, emitirSesionResponsable } = await import('../api/_tareas-lib.js');
const { horasDelMes, horasDeMasSemana, aCsv } = await import('../api/_nominas.js');

const CENTRO = 'Corte de Manga';
const deps = { enviarPush: async () => ({ enviados: 0, borrados: 0 }), avisarEmpleado: async () => {}, avisarTelegram: async () => {}, ahora: () => 5000 };

/** Base con las fichas dadas ([nombre, contrato, tope de horas de más, horas_max]) y una semana abierta. */
async function preparar(fichas) {
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, fichas.map(([n]) => [n, `h-${n}`]));
  for (const [n, horas, mas = 0, max = null] of fichas) {
    await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, horas_mas_max, horas_max) VALUES (?, ?, 'sala', ?, ?, ?)",
      args: [n, CENTRO, horas, mas, max] });
  }
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-11', 1000, 9000, 'abierta')", args: [CENTRO] });
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
    fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
  return db;
}
const turnos = async (db, emp, fechas, e = '09:00', s = '18:00') => {
  for (const f of fechas) await db.execute({
    sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, 'x', 'validado', 1)",
    args: [emp, CENTRO, f, e, s],
  });
};
const ausencia = (db, emp, fecha, tipo = 'vacaciones') => db.execute({
  sql: 'INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES (?, ?, ?, ?)', args: [emp, fecha, fecha, tipo] });
const informe = (db, mes, ahora) => horasDelMes(db, { mes, centro: CENTRO, ahora });
const de = (inf, n) => inf.filas.find((f) => f.nombre === n);
const llamar = async (db, req) => { const res = respuesta(); await atenderModulo(db, req, res, deps); return res; };
const ofrecer = (db, n, body) => llamar(db, peticion({ method: 'PUT', query: { modulo: 'horas-mas' },
  headers: { 'x-sesion-empleado': emitirSesionEmpleado(n, `h-${n}`) }, body }));
const gerencia = () => ({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') });
const D = '2027-01-12';
const UN_DIA = [{ fecha: D, desde: '15:30', hasta: '23:00' }];

test('cierre: la semana que cruza de mes cuenta en el mes de su jueves cuando acaba su domingo', async () => {
  const db = await preparar([['Carlos', 40]]);
  await turnos(db, 'Carlos', ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
  // El 1 de enero diciembre ya está cerrado, pero la semana del 28 no.
  const antes = await informe(db, '2026-12', Date.UTC(2027, 0, 1, 12));
  assert.equal(antes.cerrado, true);
  assert.equal(antes.semana_pendiente, '2026-12-28');
  assert.equal(de(antes, 'Carlos').por_encima_h, 0);
  assert.match(aCsv(antes), /Falta la semana del 28\/12: aún no ha terminado\./);
  const despues = await informe(db, '2026-12', Date.UTC(2027, 0, 4, 12));
  assert.equal(despues.semana_pendiente, '');
  assert.equal(de(despues, 'Carlos').por_encima_h, 5);
  assert.equal(de(await informe(db, '2027-01', Date.UTC(2027, 1, 15)), 'Carlos').por_encima_h, 0);
});

test('cierre: las horas que tocan se redondean a media hora, como en el generador', async () => {
  const db = await preparar([['Carlos', 40]]);
  await ausencia(db, 'Carlos', '2027-01-11');
  await turnos(db, 'Carlos', ['2027-01-12', '2027-01-13', '2027-01-14']);
  await turnos(db, 'Carlos', ['2027-01-15'], '09:00', '16:30'); // 34,5 h: 40 × 6/7 = 34,29 → 34,5
  assert.equal(de(await informe(db, '2027-01', Date.UTC(2027, 1, 15)), 'Carlos').por_encima_h, 0);
});

test('cierre: cuentan las vacaciones de la primera semana aunque caigan en el mes anterior', async () => {
  const db = await preparar([['Carlos', 40]]);
  await ausencia(db, 'Carlos', '2026-11-30');
  await turnos(db, 'Carlos', ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']); // 36 h, tocan 34,5
  const f = de(await informe(db, '2026-12', Date.UTC(2027, 1, 15)), 'Carlos');
  assert.equal(f.por_encima_h, 1.5);
  assert.deepEqual(f.ausencias, []); // la de noviembre no sale en las ausencias de diciembre
});

test('«Mi semana»: sin tope o sin haberse ofrecido no hay horas de más', async () => {
  const db = await preparar([['Niko', 20, 0, 30], ['Carlos', 40, 5]]);
  const semana = ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15'];
  await turnos(db, 'Niko', semana, '16:00', '23:00');
  await turnos(db, 'Carlos', semana);
  const mias = (n) => horasDeMasSemana(db, { centro: CENTRO, lunes: '2027-01-11', empleado: n });
  assert.equal(await mias('Niko'), 0);
  assert.equal(await mias('Carlos'), 0);
  assert.equal((await ofrecer(db, 'Carlos', { max: 5, dias: UN_DIA })).statusCode, 200);
  assert.equal(await mias('Carlos'), 5);
});

test('ofrecerse: hay que decir cuántas horas, sin valores por defecto', async () => {
  const db = await preparar([['Carlos', 40, 5]]);
  for (const max of [undefined, null, '', 0, -1, 'abc', '3', 0.3, 2.25]) {
    const r = await ofrecer(db, 'Carlos', { max, dias: UN_DIA });
    assert.equal(r.statusCode, 400, String(max));
    assert.equal(r.body.error, 'Di cuántas horas de más puedes hacer como mucho.');
  }
  assert.equal((await ofrecer(db, 'Carlos', { max: 2.5, dias: UN_DIA })).statusCode, 200);
  assert.equal((await ofrecer(db, 'Carlos', { dias: [] })).statusCode, 200);
});

test('ofrecerse: las horas van en punto o y media', async () => {
  const db = await preparar([['Carlos', 40, 5]]);
  for (const [desde, hasta] of [['17:10', '17:50'], ['01:15', '01:30'], ['17:00', '22:45']]) {
    const r = await ofrecer(db, 'Carlos', { max: 2, dias: [{ fecha: D, desde, hasta }] });
    assert.equal(r.statusCode, 400, `${desde}-${hasta}`);
    assert.match(r.body.error, /en punto o y media/);
  }
  assert.equal((await ofrecer(db, 'Carlos', { max: 2, dias: [{ fecha: D, desde: '01:00', hasta: '01:30' }] })).statusCode, 200);
});

test('gerencia no ve ofertas de quien ya no tiene tope', async () => {
  const db = await preparar([['Carlos', 40, 5]]);
  await ofrecer(db, 'Carlos', { max: 2, dias: UN_DIA });
  await db.execute("UPDATE horario_fichas SET horas_mas_max = 0");
  const r = await llamar(db, peticion({ query: { modulo: 'gestion', que: 'semana', centro: CENTRO, lunes: '2027-01-11' }, headers: gerencia() }));
  assert.deepEqual(r.body.horasMas, []);
});

for (const archivo of ['horarios-gestion.js', 'persona.js']) {
  test(`${archivo}: el turno fijo se normaliza o se rechaza, nunca se pierde`, () => {
    const fuente = readFileSync(new URL(`../${archivo}`, import.meta.url), 'utf8').match(/^function turnoFijo[\s\S]*?^}/m);
    assert.ok(fuente, 'falta turnoFijo');
    const turnoFijo = new Function(`${fuente[0]}; return turnoFijo;`)();
    assert.equal(turnoFijo('9:00-17:00'), '09:00-17:00');
    assert.equal(turnoFijo(' 10:00 - 18:00 '), '10:00-18:00');
    assert.equal(turnoFijo(''), '');
    for (const malo of ['9-17', '25:00-26:00', '9:00', 'mañanas']) assert.equal(turnoFijo(malo), null, malo);
  });
}
