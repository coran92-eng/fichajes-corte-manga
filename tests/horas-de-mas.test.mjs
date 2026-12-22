// Horas de más (Coran, 22 dic 2026): al pedir sus días, cada uno puede ofrecerse para hacer horas de más
// esa semana (qué días, a qué horas y como mucho cuántas). Solo quien tiene tope en su ficha (lo pone
// gerencia): jornada completa, extraordinarias; media jornada, complementarias por debajo de 40 h.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, respuesta, peticion, crearEmpleados } from './ayuda.mjs';

process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.ADMIN_PASSWORD = 'adm';

const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { emitirSesionEmpleado, emitirSesionResponsable } = await import('../api/_tareas-lib.js');
const { horasDelMes, aCsv } = await import('../api/_nominas.js');

const CENTRO = 'Corte de Manga';
let db;
let ahora = 5000;
const deps = {
  enviarPush: async () => ({ enviados: 0, borrados: 0 }),
  avisarEmpleado: async () => {},
  avisarTelegram: async () => {},
  ahora: () => ahora,
};
const sesion = (n, h) => ({ 'x-sesion-empleado': emitirSesionEmpleado(n, h) });
const gerencia = () => ({ 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') });
const llamar = async (req) => { const res = respuesta(); await atenderModulo(db, req, res, deps); return res; };
const ver = (n, h) => llamar(peticion({ query: { modulo: 'mis-dias' }, headers: sesion(n, h) }));
const ofrecer = (n, h, body) => llamar(peticion({ method: 'PUT', query: { modulo: 'horas-mas' }, headers: sesion(n, h), body }));
const ficha = (body) => llamar(peticion({ method: 'PUT', query: { modulo: 'gestion', que: 'ficha' }, headers: gerencia(),
  body: { centro: CENTRO, areas: 'sala', ...body } }));

before(async () => {
  db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Carlos', 'h1'], ['Paola', 'h2'], ['Niko', 'h3']]);
  for (const [n, areas, horas, mas] of [['Carlos', 'sala', 40, 8], ['Paola', 'sala', 30, 0], ['Niko', 'cocina', 20, 6]]) {
    await db.execute({ sql: 'INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato, horas_mas_max) VALUES (?, ?, ?, ?, ?)',
      args: [n, CENTRO, areas, horas, mas] });
  }
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, '2027-01-11', 1000, 9000, 'abierta')", args: [CENTRO] });
  await db.execute(`CREATE TABLE IF NOT EXISTS fichajes (id INTEGER PRIMARY KEY AUTOINCREMENT, empleado TEXT, tipo TEXT,
    fecha TEXT, hora TEXT, timestamp INTEGER, centro TEXT DEFAULT '')`);
  for (let i = 0; i < 7; i++) {
    for (const area of ['sala', 'cocina']) await db.execute({ sql: 'INSERT INTO horario_plazas VALUES (?, ?, ?, 2)', args: [CENTRO, `2027-01-1${1 + i}`, area] });
  }
});

test('sin tope en la ficha no se puede ofrecer', async () => {
  const r = await ver('Paola', 'h2');
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.horasMas.puede, false);
  const p = await ofrecer('Paola', 'h2', { max: 2, dias: [{ fecha: '2027-01-12', desde: '15:30', hasta: '23:00' }] });
  assert.equal(p.statusCode, 403);
  assert.match(p.body.error, /gerencia/i);
});

test('jornada completa: se ofrece y luego lo ve tal cual', async () => {
  const antes = await ver('Carlos', 'h1');
  assert.deepEqual(antes.body.horasMas, { puede: true, tope: 8, tipo: 'extraordinarias', max: null, dias: [] });
  const r = await ofrecer('Carlos', 'h1', { max: 4, dias: [
    { fecha: '2027-01-12', desde: '15:30', hasta: '23:00' },
    { fecha: '2027-01-15', desde: '07:30', hasta: '01:30' },
  ] });
  assert.equal(r.statusCode, 200);
  const despues = await ver('Carlos', 'h1');
  assert.equal(despues.body.horasMas.max, 4);
  assert.deepEqual(despues.body.horasMas.dias, [
    { fecha: '2027-01-12', desde: '15:30', hasta: '23:00' },
    { fecha: '2027-01-15', desde: '07:30', hasta: '01:30' },
  ]);
});

test('media jornada: son complementarias', async () => {
  const r = await ver('Niko', 'h3');
  assert.equal(r.body.horasMas.tipo, 'complementarias');
  assert.equal(r.body.horasMas.tope, 6);
});

test('volver a guardar sustituye lo de antes; sin días, ya no se ofrece', async () => {
  await ofrecer('Niko', 'h3', { max: 3, dias: [{ fecha: '2027-01-13', desde: '17:00', hasta: '23:00' }] });
  await ofrecer('Niko', 'h3', { max: 2, dias: [{ fecha: '2027-01-14', desde: '17:00', hasta: '22:00' }] });
  let r = await ver('Niko', 'h3');
  assert.deepEqual(r.body.horasMas.dias, [{ fecha: '2027-01-14', desde: '17:00', hasta: '22:00' }]);
  assert.equal(r.body.horasMas.max, 2);
  await ofrecer('Niko', 'h3', { dias: [] });
  r = await ver('Niko', 'h3');
  assert.deepEqual([r.body.horasMas.dias, r.body.horasMas.max], [[], null]);
});

test('lo que no vale se rechaza con su motivo', async () => {
  const malos = [
    [{ max: 2, dias: [{ fecha: '2027-01-20', desde: '15:30', hasta: '23:00' }] }, /semana/],
    [{ max: 2, dias: [{ fecha: '2027-01-12', desde: '23:00', hasta: '15:30' }] }, /antes/],
    [{ max: 2, dias: [{ fecha: '2027-01-12', desde: '15:3', hasta: '23:00' }] }, /hora/i],
    [{ max: 2, dias: [{ fecha: '2027-01-12', desde: '05:00', hasta: '09:00' }] }, /07:30/],
    [{ max: 9, dias: [{ fecha: '2027-01-12', desde: '15:30', hasta: '23:00' }] }, /8 h/],
    [{ max: 0, dias: [{ fecha: '2027-01-12', desde: '15:30', hasta: '23:00' }] }, /horas/],
  ];
  for (const [body, motivo] of malos) {
    const r = await ofrecer('Carlos', 'h1', body);
    assert.equal(r.statusCode, 400, JSON.stringify(body));
    assert.match(r.body.error, motivo);
  }
});

test('un día pedido libre no se puede ofrecer, y pedir libre quita lo ofrecido ese día', async () => {
  const libre = await llamar(peticion({ method: 'POST', query: { modulo: 'mis-dias' }, headers: sesion('Carlos', 'h1'),
    body: { fecha: '2027-01-15', tipo: 'libre' } }));
  assert.equal(libre.statusCode, 201);
  let r = await ver('Carlos', 'h1');
  assert.ok(!r.body.horasMas.dias.some((d) => d.fecha === '2027-01-15'));
  const p = await ofrecer('Carlos', 'h1', { max: 4, dias: [{ fecha: '2027-01-15', desde: '15:30', hasta: '23:00' }] });
  assert.equal(p.statusCode, 409);
  assert.match(p.body.error, /libre/);
});

test('gerencia ve quién se ofrece y cuánto', async () => {
  await ofrecer('Carlos', 'h1', { max: 3, dias: [{ fecha: '2027-01-12', desde: '15:30', hasta: '23:00' }] });
  const r = await llamar(peticion({ query: { modulo: 'gestion', que: 'semana', centro: CENTRO, lunes: '2027-01-11' }, headers: gerencia() }));
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.body.horasMas, [{ empleado: 'Carlos', max: 3, tipo: 'extraordinarias', dias: [{ fecha: '2027-01-12', desde: '15:30', hasta: '23:00' }] }]);
});

test('con el plazo cerrado ya no se puede cambiar', async () => {
  ahora = 9500;
  const r = await ofrecer('Carlos', 'h1', { max: 2, dias: [{ fecha: '2027-01-12', desde: '15:30', hasta: '23:00' }] });
  ahora = 5000;
  assert.equal(r.statusCode, 409);
  assert.match(r.body.error, /plazo/i);
});

test('ficha: el tope de horas de más tiene sus límites', async () => {
  // Media jornada: contrato y complementarias tienen que quedar POR DEBAJO de la jornada completa
  // (ET art. 12.5.c): con 30 h de contrato, 10 h de más serían 40 y ya no vale; 9,5 sí.
  const parcialDeMas = await ficha({ empleado: 'Paola', horas_contrato: 30, horas_mas_max: 10 });
  assert.equal(parcialDeMas.statusCode, 400);
  assert.match(parcialDeMas.body.error, /por debajo de 40 h.*9,5 h/);
  assert.equal((await ficha({ empleado: 'Paola', horas_contrato: 30, horas_mas_max: 9.5 })).statusCode, 200);
  // Jornada completa: con 9 h al día y 2 días libres seguidos no caben más de 5 h de más.
  const completaDeMas = await ficha({ empleado: 'Carlos', horas_contrato: 40, horas_mas_max: 6 });
  assert.equal(completaDeMas.statusCode, 400);
  assert.match(completaDeMas.body.error, /5 h/);
  assert.equal((await ficha({ empleado: 'Carlos', horas_contrato: 40, horas_mas_max: 5 })).statusCode, 200);
  assert.equal((await ficha({ empleado: 'Carlos', horas_contrato: 40, horas_mas_max: -1 })).statusCode, 400);
  // Una app sin actualizar no manda el campo: se queda como estaba.
  assert.equal((await ficha({ empleado: 'Carlos', horas_contrato: 40 })).statusCode, 200);
  const f = await db.execute("SELECT empleado, horas_mas_max FROM horario_fichas WHERE empleado IN ('Paola', 'Carlos') ORDER BY empleado");
  assert.deepEqual(f.rows.map((x) => [x.empleado, x.horas_mas_max]), [['Carlos', 5], ['Paola', 9.5]]);
});

test('cierre del mes: horas por encima del contrato en el horario, por semanas', async () => {
  const H = (emp, fecha, e, s) => db.execute({
    sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES (?, ?, ?, ?, ?, 'x', 'validado', 1)",
    args: [emp, CENTRO, fecha, e, s],
  });
  // Carlos (40 h): semana del 1 de febrero con 45 h; la del 8, con 40.
  for (let i = 1; i <= 5; i++) await H('Carlos', `2027-02-0${i}`, '09:00', '18:00');
  for (let i = 8; i <= 12; i++) await H('Carlos', `2027-02-${String(i).padStart(2, '0')}`, '10:00', '18:00');
  // Niko (20 h): 23 h la semana del 1 de febrero, que acaba en un turno de noche.
  await H('Niko', '2027-02-01', '17:00', '23:00'); await H('Niko', '2027-02-02', '17:00', '23:00');
  await H('Niko', '2027-02-03', '17:00', '23:00'); await H('Niko', '2027-02-04', '19:00', '00:00');
  // Carlos se había ofrecido esas dos semanas.
  for (const lunes of ['2027-02-01', '2027-02-08']) await db.execute({
    sql: "INSERT INTO horario_disponibilidad (centro, lunes, empleado, fecha, desde, hasta, creado_en) VALUES (?, ?, 'Carlos', ?, '07:30', '01:30', 1)",
    args: [CENTRO, lunes, lunes],
  });
  const inf = await horasDelMes(db, { mes: '2027-02', centro: CENTRO, ahora: Date.UTC(2027, 2, 2) });
  const de = (n) => inf.filas.find((f) => f.nombre === n);
  assert.deepEqual([de('Carlos').por_encima_h, de('Carlos').por_encima_tipo], [5, 'extraordinarias']);
  assert.deepEqual([de('Niko').por_encima_h, de('Niko').por_encima_tipo], [3, 'complementarias']);
  assert.equal(de('Paola').por_encima_h, 0);
  // En «Mi semana», cada uno ve las suyas (solo de la semana publicada de su local).
  const mia = await llamar(peticion({ query: { modulo: 'cuadrante', centro: CENTRO, lunes: '2027-02-01' }, headers: sesion('Carlos', 'h1') }));
  assert.equal(mia.statusCode, 200);
  assert.equal(mia.body.mis_horas_de_mas, 5);
  const normal = await llamar(peticion({ query: { modulo: 'cuadrante', centro: CENTRO, lunes: '2027-02-08' }, headers: sesion('Carlos', 'h1') }));
  assert.equal(normal.body.mis_horas_de_mas, 0);
  const csv = aCsv(inf);
  assert.match(csv, /Por encima del contrato \(horario\)/);
  assert.match(csv.split('\r\n').find((l) => l.startsWith('Carlos')), /;5;extraordinarias/);
});
