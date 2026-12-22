// Restricción «la ha pedido él»: lo que le falte de contrato esa semana sale de su bolsa de horas,
// con la nota de por qué, y él lo ve (Coran, 9 dic 2026: Carlos hace 39,5 h la semana del 11).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, respuesta, peticion, crearEmpleados } from './ayuda.mjs';

process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.ADMIN_PASSWORD = 'adm';

const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo, alValidarSemana } = await import('../api/_horarios-modulos.js');
const { bolsaDe } = await import('../api/_festivos.js');
const { emitirSesionResponsable } = await import('../api/_tareas-lib.js');

const CM = 'Corte de Manga';
const SEMANA = '2027-W02';
const LUNES = '2027-01-11';
const ADM = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
let db, pushes;

const deps = () => ({ ahora: () => Date.UTC(2027, 0, 9, 10), enviarPush: async (_db, nombres, carga) => { pushes.push([nombres, carga]); return { enviados: 1 }; } });
const llamar = async (req) => { const res = respuesta(); await atenderModulo(db, req, res, deps()); return res; };
const marcar = (body) => llamar(peticion({ method: 'POST', query: { modulo: 'gestion', centro: CM, que: 'restriccion' }, headers: ADM, body }));
const quitar = (id) => llamar(peticion({ method: 'DELETE', query: { modulo: 'gestion', centro: CM, que: 'restriccion', id }, headers: ADM }));
const turno = (fecha, e, s) => db.execute({
  sql: `INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en, notas)
        VALUES ('Carlos', ?, ?, ?, ?, ?, 'pendiente', 1, 'auto')`,
  args: [CM, fecha, e, s, SEMANA],
});
// 39,5 h: cuatro de 8 h y el domingo de 10:00 a 17:30 (no puede a partir de las 17:30).
const semanaDeCarlos = async () => {
  for (const f of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) await turno(f, '15:00', '23:00');
  await turno('2027-01-17', '10:00', '17:30');
};
const validar = async () => {
  await db.execute({ sql: "UPDATE horarios SET estado = 'validado' WHERE semana = ?", args: [SEMANA] });
  await alValidarSemana(db, SEMANA, CM, deps());
};
const descuentos = async () => (await bolsaDe(db, { nombre: 'Carlos', ahora: Date.UTC(2027, 0, 20) })).movimientos
  .filter((m) => m.tipo === 'restriccion');
const avisosABolsa = () => pushes.filter(([, c]) => /bolsa/i.test(c.titulo));

beforeEach(async () => {
  db = baseDePrueba();
  pushes = [];
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Carlos', 'h1']]);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre = 'Carlos'", args: [CM] });
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Carlos', ?, 'sala', 40)", args: [CM] });
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, ?, 0, 1, 'generada')", args: [CM, LUNES] });
});

test('con la casilla: al publicar la semana, lo que le falta de contrato sale de su bolsa, con la nota, y se le avisa', async () => {
  const r = await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  await semanaDeCarlos();
  assert.deepEqual(await descuentos(), [], 'antes de publicar no se descuenta nada');

  await validar();
  const d = await descuentos();
  assert.equal(d.length, 1);
  assert.equal(d[0].horas, -0.5);
  assert.equal(d[0].fecha, '2027-01-17');
  assert.match(d[0].detalle, /semana del 11\/01/i);
  assert.match(d[0].detalle, /39,5 h de 40/);
  assert.match(d[0].detalle, /dom 17.*17:30/i);
  const avisos = avisosABolsa();
  assert.equal(avisos.length, 1);
  assert.deepEqual(avisos[0][0], ['Carlos']);
  assert.match(avisos[0][1].cuerpo, /0,5 h/);

  // Validar otra vez no lo duplica ni vuelve a avisar.
  await validar();
  assert.equal((await descuentos()).length, 1);
  assert.equal(avisosABolsa().length, 1);

  // La lista de restricciones dice que va a su bolsa.
  const l = (await llamar(peticion({ query: { modulo: 'gestion', centro: CM, que: 'restricciones' }, headers: ADM }))).body.restricciones;
  assert.equal(l[0].de_su_parte, 1);
});

test('sin la casilla no se descuenta; y si se quita la restricción con la semana publicada, el descuento desaparece', async () => {
  await semanaDeCarlos();
  const sin = await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30' });
  await validar();
  assert.deepEqual(await descuentos(), []);

  await quitar(sin.body.id);
  const con = await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  assert.equal((await descuentos()).length, 1, 'con la semana ya publicada, se aplica al marcarla');
  await quitar(con.body.id);
  assert.deepEqual(await descuentos(), []);
});

test('si luego llega a su contrato, se quita; con vacaciones, el contrato se prorratea como en el motor', async () => {
  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  await semanaDeCarlos();
  await validar();
  assert.equal((await descuentos()).length, 1);

  // Se le pone media hora más el lunes y se vuelve a validar: ya no le falta nada.
  await db.execute("UPDATE horarios SET hora_salida = '23:30' WHERE fecha = '2027-01-11'");
  await validar();
  assert.deepEqual(await descuentos(), []);

  // Un día de vacaciones: 40 × 6/7 = 34,5 h. Con 32 h (los cuatro turnos de 8 h), le faltan 2,5.
  await db.execute("DELETE FROM horarios WHERE fecha = '2027-01-17'");
  await db.execute("UPDATE horarios SET hora_salida = '23:00' WHERE fecha = '2027-01-11'");
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Carlos', '2027-01-16', '2027-01-16', 'vacaciones')");
  await validar();
  assert.deepEqual((await descuentos()).map((m) => m.horas), [-2.5]);
});

test('la casilla se puede cambiar en una restricción ya puesta (la de Carlos se marcó antes de que existiera)', async () => {
  const r = await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30' });
  await semanaDeCarlos();
  await validar();
  assert.deepEqual(await descuentos(), []);
  const cambiar = (valor) => llamar(peticion({ method: 'PUT', query: { modulo: 'gestion', centro: CM, que: 'restriccion', id: r.body.id }, headers: ADM, body: { de_su_parte: valor } }));
  const on = await cambiar(true);
  assert.equal(on.statusCode, 200, JSON.stringify(on.body));
  assert.match(on.body.avisos.join(' '), /0,5 h de su bolsa/);
  assert.deepEqual((await descuentos()).map((m) => m.horas), [-0.5]);
  await cambiar(false);
  assert.deepEqual(await descuentos(), []);
  const enc = await llamar(peticion({ method: 'PUT', query: { modulo: 'gestion', centro: CM, que: 'restriccion', id: r.body.id }, headers: { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') }, body: { de_su_parte: true } }));
  assert.equal(enc.statusCode, 403);
});

test('un día de compensación cuenta su jornada (40 ÷ 5 = 8 h), como en la bolsa y en el motor', async () => {
  // Coran, 9 dic 2026 (Jacko): con compensación, a cuatro turnos de 8 h no le falta nada (32 + 8 = 40).
  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'dia', de_su_parte: true });
  for (const f of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) await turno(f, '15:00', '23:00');
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Carlos', '2027-01-15', '2027-01-15', 'compensacion')");
  await validar();
  assert.deepEqual(await descuentos(), []);
});

test('publicar en otro local la misma semana no borra el descuento de la gente de este', async () => {
  const SA = 'La Sastreria BCN';
  await db.execute({ sql: "INSERT INTO empleados (nombre, centro, pin_hash) VALUES ('Paola', ?, 'h9')", args: [SA] });
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Paola', ?, 'sala', 20)", args: [SA] });
  for (const f of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) {
    await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Paola', ?, ?, '10:00', '14:00', ?, 'validado', 1)", args: [SA, f, SEMANA] });
  }
  await db.execute({ sql: "INSERT INTO horario_restricciones (centro, empleado, fecha, tipo, creado_en, de_su_parte) VALUES (?, 'Paola', '2027-01-15', 'dia', 1, 1)", args: [SA] });
  await alValidarSemana(db, SEMANA, SA, deps());
  const dePaola = async () => (await bolsaDe(db, { nombre: 'Paola', ahora: Date.UTC(2027, 0, 20) })).movimientos
    .filter((m) => m.tipo === 'restriccion').map((m) => m.horas);
  assert.deepEqual(await dePaola(), [-4]);

  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  await semanaDeCarlos();
  await db.execute({ sql: "UPDATE horarios SET estado = 'validado' WHERE centro = ?", args: [CM] });
  await alValidarSemana(db, SEMANA, CM, deps());
  assert.deepEqual(await dePaola(), [-4]);
  assert.deepEqual((await descuentos()).map((m) => m.horas), [-0.5]);
});
