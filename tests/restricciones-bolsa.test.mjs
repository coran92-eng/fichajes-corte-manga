// Le faltan horas de contrato por lo que pidió: se le PREGUNTA si salen de su bolsa (Coran, 26 dic 2026; desde
// el 9 de diciembre se restaban sin preguntar: 39,5 h la semana del 11).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, respuesta, peticion, crearEmpleados } from './ayuda.mjs';

process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.ADMIN_PASSWORD = 'adm';

const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo, alValidarSemana } = await import('../api/_horarios-modulos.js');
const { bolsaDe, prepararBolsa } = await import('../api/_festivos.js');
const { emitirSesionEmpleado, emitirSesionResponsable, initSchema } = await import('../api/_tareas-lib.js');
const { prepararPreguntas, repasarPreguntas } = await import('../api/_restricciones-bolsa.js');
const { verHoy } = await import('../api/_hoy.js');

const CM = 'Corte de Manga';
const SEMANA = '2027-W02';
const LUNES = '2027-01-11';
const ADM = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
let db, pushes, ahora;

const deps = () => ({ ahora: () => ahora, enviarPush: async (_db, nombres, carga) => { pushes.push([nombres, carga]); return { enviados: 1 }; } });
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
const YO = { 'x-sesion-empleado': emitirSesionEmpleado('Carlos', 'h1') };
const mio = async () => (await llamar(peticion({ query: { modulo: 'personal' }, headers: YO }))).body.preguntas;
const contestar = (id, acepta, headers = YO) => llamar(peticion({ method: 'POST', query: { modulo: 'personal', accion: 'bolsa' }, headers, body: { id, acepta } }));
const conBolsa = (horas, quien = 'Carlos') => db.execute({ sql: "INSERT INTO festivos_bolsa_inicio (empleado, inicio, saldo_inicial_h) VALUES (?, '2026-01-01', ?) ON CONFLICT(empleado) DO UPDATE SET saldo_inicial_h = excluded.saldo_inicial_h", args: [quien, horas] });
const paraHoy = async () => (await verHoy(db, ahora, { gerencia: true })).bolsa.map((p) => `${p.empleado} ${p.horas} ${p.estado}`);
const resumen = (horas_motivo) => db.execute({ sql: 'UPDATE horario_semanas SET resumen = ? WHERE lunes = ?', args: [JSON.stringify({ horas_motivo }), LUNES] });
const descuentos = async () => (await bolsaDe(db, { nombre: 'Carlos', ahora: Date.UTC(2027, 0, 20) })).movimientos
  .filter((m) => m.tipo === 'restriccion');
const avisosABolsa = () => pushes.filter(([, c]) => /bolsa/i.test(c.titulo));

beforeEach(async () => {
  db = baseDePrueba();
  pushes = [];
  ahora = Date.UTC(2027, 0, 9, 10);
  await initSchema(db);
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Carlos', 'h1']]);
  await db.execute({ sql: "UPDATE empleados SET centro = ? WHERE nombre = 'Carlos'", args: [CM] });
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Carlos', ?, 'sala', 40)", args: [CM] });
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, ?, 0, 1, 'generada')", args: [CM, LUNES] });
  await prepararBolsa(db);
  await prepararPreguntas(db);
  await conBolsa(20);
});

test('con la casilla: al publicar se le pregunta; si dice que sí, sale de su bolsa con la nota', async () => {
  const r = await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  await semanaDeCarlos();
  assert.deepEqual(await mio(), [], 'antes de publicar no se pregunta nada');

  await validar();
  assert.deepEqual(await descuentos(), [], 'preguntar no es restar');
  const avisos = avisosABolsa();
  assert.equal(avisos.length, 1);
  assert.deepEqual(avisos[0][0], ['Carlos']);
  assert.match(avisos[0][1].titulo, /11\/01.*0,5 h/);
  assert.match(avisos[0][1].cuerpo, /39,5 h de 40.*dom 17.*Si no contestas, no se resta nada/);
  const [p] = await mio();
  assert.deepEqual([p.horas, p.hechas, p.objetivo, p.tiene, p.quedarian, p.dias], [0.5, 39.5, 40, 20, 19.5, ['2027-01-17']]);

  // Validar otra vez no lo duplica ni vuelve a avisar.
  await validar();
  assert.equal((await mio()).length, 1);
  assert.equal(avisosABolsa().length, 1);

  // Solo contesta él, y dos toques seguidos no restan dos veces.
  assert.equal((await contestar(p.id, true, { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') })).statusCode, 403);
  assert.equal((await contestar(p.id, 'sí')).statusCode, 400);
  const dos = await Promise.all([contestar(p.id, true), contestar(p.id, true)]);
  assert.deepEqual(dos.map((x) => x.statusCode).sort(), [200, 409]);
  assert.equal(dos.find((x) => x.statusCode === 200).body.quedan, 19.5);
  const d = await descuentos();
  assert.deepEqual(d.map((m) => [m.horas, m.fecha]), [[-0.5, '2027-01-17']]);
  assert.match(d[0].detalle, /semana del 11\/01: 39,5 h de 40 .*dom 17: no puede a partir de las 17:30/i);
  assert.deepEqual(await mio(), []);
  assert.deepEqual(await paraHoy(), [], 'si dice que sí, gerencia no tiene nada que hacer');
  await validar();
  assert.equal((await descuentos()).length, 1);
});

test('si dice que no, no se toca nada y gerencia lo ve hasta que lo da por visto; luego puede cambiar a sí', async () => {
  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  await semanaDeCarlos();
  await validar();
  const [p] = await mio();
  pushes = [];
  assert.equal((await contestar(p.id, false)).statusCode, 200);
  assert.deepEqual(await descuentos(), []);
  assert.deepEqual(await mio(), []);
  assert.ok(pushes.some(([, c]) => /Carlos no quiere que se le resten 0,5 h/.test(c.titulo)));
  assert.deepEqual(await paraHoy(), ['Carlos 0.5 no']);
  await validar();
  assert.deepEqual(await mio(), [], 'no se le insiste');
  await llamar(peticion({ method: 'POST', query: { modulo: 'hoy', accion: 'visto' }, headers: ADM, body: { tipo: 'bolsa', ref: `${p.id}-no` } }));
  assert.deepEqual(await paraHoy(), []);
  assert.equal((await contestar(p.id, true)).statusCode, 200, 'lo hablan y cambia de idea');
  assert.deepEqual((await descuentos()).map((m) => m.horas), [-0.5]);
});

test('sin horas en la bolsa no se le pregunta: lo ve gerencia; y cuando le llegan, se le pregunta', async () => {
  await conBolsa(0);
  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  await semanaDeCarlos();
  await validar();
  assert.equal(avisosABolsa().length, 0);
  assert.deepEqual(await mio(), []);
  assert.deepEqual(await paraHoy(), ['Carlos 0.5 sin_horas']);
  // Le aprueban sus festivos: al pasar el reloj, a mediodía, se le pregunta.
  await conBolsa(16);
  assert.deepEqual(await repasarPreguntas(db, Date.UTC(2027, 0, 9, 22), deps()), { recordadas: 0, preguntadas: 0 }, 'de noche no');
  assert.deepEqual(await repasarPreguntas(db, Date.UTC(2027, 0, 9, 12), deps()), { recordadas: 0, preguntadas: 1 });
  assert.equal((await mio())[0].tiene, 16);
  assert.deepEqual(await paraHoy(), []);
});

test('si no contesta: un recordatorio al día siguiente y, a los tres días, lo ve gerencia; nunca se resta solo', async () => {
  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  await semanaDeCarlos();
  await validar();
  const dia = (n, h = 12) => Date.UTC(2027, 0, n, h);
  assert.equal((await repasarPreguntas(db, dia(9, 13), deps())).recordadas, 0, 'el mismo día no');
  assert.equal((await repasarPreguntas(db, dia(10), deps())).recordadas, 1);
  assert.equal((await repasarPreguntas(db, dia(11), deps())).recordadas, 0, 'solo uno');
  ahora = dia(11);
  assert.deepEqual(await paraHoy(), []);
  ahora = dia(12, 11);
  assert.deepEqual(await paraHoy(), ['Carlos 0.5 pendiente']);
  assert.deepEqual(await descuentos(), []);
});

test('sin la casilla no se pregunta; y si se quita la restricción con la semana publicada, se deshace', async () => {
  await semanaDeCarlos();
  const sin = await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30' });
  await validar();
  assert.deepEqual(await mio(), []);

  await quitar(sin.body.id);
  const con = await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  const [p] = await mio();
  assert.ok(p, 'con la semana ya publicada, se le pregunta al marcarla');
  await contestar(p.id, true);
  assert.equal((await descuentos()).length, 1);
  await quitar(con.body.id);
  assert.deepEqual(await descuentos(), []);
  assert.deepEqual(await mio(), []);
});

test('si luego llega a su contrato, se quita; si le faltan menos, vale lo que aceptó; si le faltan más, se le vuelve a preguntar', async () => {
  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'dia', de_su_parte: true });
  for (const f of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) await turno(f, '15:00', '23:00');   // 32 de 40
  await validar();
  await contestar((await mio())[0].id, true);
  assert.deepEqual((await descuentos()).map((m) => m.horas), [-8]);

  await db.execute("UPDATE horarios SET hora_salida = '00:00' WHERE fecha <= '2027-01-12'");   // 34 de 40
  await validar();
  assert.deepEqual((await descuentos()).map((m) => m.horas), [-6], 'aceptó 8: con 6 no hace falta preguntar');
  assert.deepEqual(await mio(), []);

  await db.execute("DELETE FROM horarios WHERE fecha >= '2027-01-13'");   // 18 de 40
  await validar();
  assert.deepEqual(await descuentos(), [], 'lo de antes ya no vale');
  assert.deepEqual((await mio()).map((x) => x.horas), []);   // 22 h: no le llegan las 20 de la bolsa
  assert.deepEqual(await paraHoy(), ['Carlos 22 sin_horas']);

  // Un día de vacaciones: 40 × 6/7 = 34,5 h.
  await turno('2027-01-13', '15:00', '23:00'); await turno('2027-01-14', '15:00', '21:00');   // 32
  await db.execute("INSERT INTO horario_ausencias (empleado, desde, hasta, tipo) VALUES ('Carlos', '2027-01-16', '2027-01-16', 'vacaciones')");
  await validar();
  assert.deepEqual((await mio()).map((x) => [x.horas, x.objetivo]), [[2.5, 34.5]]);
});

test('lo que ya se restó antes de que la app preguntara se queda como estaba', async () => {
  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  await semanaDeCarlos();
  await db.execute({ sql: "INSERT INTO festivos_movimientos (empleado, fecha, horas, tipo, nota, creado_en, creado_por) VALUES ('Carlos', '2027-01-17', -0.5, 'restriccion', 'la de antes', ?, 'app')", args: [1] });
  await validar();
  assert.deepEqual(await mio(), []);
  assert.deepEqual((await descuentos()).map((m) => m.horas), [-0.5]);
});

// Puede salir por debajo sin haber pedido nada: por ejemplo, si solo esa persona puede abrir los días que libra otra.
test('manda el porqué del generador: si no es por lo que pidió, ni se le pregunta ni se le resta', async () => {
  for (const f of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) await turno(f, '15:00', '00:00');   // 36 de 40
  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  await resumen({ Carlos: { horas: 4, objetivo: 40, causa: 'otro', dias: [], otros: [{ empleado: 'Marta', dias: ['2027-01-12', '2027-01-13'] }], abrir: ['Nico', 'Vera'] } });
  await validar();
  assert.deepEqual(await mio(), []);
  assert.deepEqual(await paraHoy(), []);

  // Gerencia lo ve en la semana, con lo que lo arregla.
  const v = (await llamar(peticion({ query: { modulo: 'gestion', centro: CM, que: 'semana', lunes: LUNES }, headers: ADM }))).body.faltanHoras;
  assert.deepEqual([v[0].empleado, v[0].hechas, v[0].objetivo], ['Carlos', 36, 40]);
  assert.equal(v[0].motivo, 'No es cosa suya: Marta no trabaja el mar 12 y el mié 13. No se le resta nada. Se arregla si Nico o Vera pueden abrir: márcalo en su ficha y vuelve a generar.');
});

test('un día libre que pidió y le quita horas también se le pregunta, sin que gerencia marque nada', async () => {
  for (const f of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) await turno(f, '15:00', '00:00');
  for (const f of ['2027-01-15', '2027-01-17']) await db.execute({ sql: "INSERT INTO horario_peticiones (centro, lunes, empleado, fecha, tipo, area, creado_en) VALUES (?, ?, 'Carlos', ?, 'libre', 'sala', 1)", args: [CM, LUNES, f] });
  await resumen({ carlos: { horas: 4, objetivo: 40, causa: 'suya', dias: ['2027-01-17'], otros: [], abrir: [] } });
  await validar();
  const [p] = await mio();
  assert.deepEqual([p.horas, p.dias], [4, ['2027-01-17']], 'solo el día que le quita las horas');
  assert.match(p.nota, /dom 17: día libre/);
});

test('al publicar la semana entera se avisa de a quién le faltan horas, y hay que confirmarlo', async () => {
  const { revisarAntesDePublicar } = await import('../api/_horarios-modulos.js');
  for (const f of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) await turno(f, '15:00', '00:00');
  await resumen({ Carlos: { horas: 4, objetivo: 40, causa: 'cabe', dias: [], otros: [], abrir: [] } });
  const x = (await revisarAntesDePublicar(db, { semana: SEMANA, centro: CM })).incidencias.filter((i) => i.codigo === 'HORAS_POR_DEBAJO');
  assert.deepEqual(x.map((i) => i.texto), ['Carlos: 36 h de 40 h, le faltan 4. Sus horas caben: vuelve a generar la semana o ponle a mano el turno que falta. No se le resta nada.'.replace('40 h,', '40,')]);
  // Turnos sueltos o un local sin horario automático: como siempre.
  assert.deepEqual((await revisarAntesDePublicar(db, { semana: SEMANA, centro: 'Otro local' })).incidencias.filter((i) => i.codigo === 'HORAS_POR_DEBAJO'), []);
});

test('la casilla se puede cambiar en una restricción ya puesta', async () => {
  const r = await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30' });
  await semanaDeCarlos();
  await validar();
  const cambiar = (valor) => llamar(peticion({ method: 'PUT', query: { modulo: 'gestion', centro: CM, que: 'restriccion', id: r.body.id }, headers: ADM, body: { de_su_parte: valor } }));
  const on = await cambiar(true);
  assert.equal(on.statusCode, 200, JSON.stringify(on.body));
  assert.match(on.body.avisos.join(' '), /se le pregunta si las 0,5 h que le faltan salen de su bolsa/);
  await contestar((await mio())[0].id, true);
  assert.match((await cambiar(false)).body.avisos.join(' '), /Se quita el descuento/);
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
  assert.deepEqual(await mio(), []);
});

test('publicar en otro local la misma semana no toca lo de la gente de este', async () => {
  const SA = 'La Sastreria BCN';
  await db.execute({ sql: "INSERT INTO empleados (nombre, centro, pin_hash) VALUES ('Paola', ?, 'h9')", args: [SA] });
  await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES ('Paola', ?, 'sala', 20)", args: [SA] });
  await conBolsa(10, 'Paola');
  for (const f of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14']) {
    await db.execute({ sql: "INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en) VALUES ('Paola', ?, ?, '10:00', '14:00', ?, 'validado', 1)", args: [SA, f, SEMANA] });
  }
  await db.execute({ sql: "INSERT INTO horario_restricciones (centro, empleado, fecha, tipo, creado_en, de_su_parte) VALUES (?, 'Paola', '2027-01-15', 'dia', 1, 1)", args: [SA] });
  await alValidarSemana(db, SEMANA, SA, deps());
  const ELLA = { 'x-sesion-empleado': emitirSesionEmpleado('Paola', 'h9') };
  const suya = (await llamar(peticion({ query: { modulo: 'personal' }, headers: ELLA }))).body.preguntas;
  assert.deepEqual(suya.map((p) => p.horas), [4], 'también en un local sin horario automático');
  assert.equal((await contestar(suya[0].id, true)).statusCode, 404, 'nadie contesta por otro');
  await contestar(suya[0].id, true, ELLA);
  const dePaola = async () => (await bolsaDe(db, { nombre: 'Paola', ahora: Date.UTC(2027, 0, 20) })).movimientos.filter((m) => m.tipo === 'restriccion').map((m) => m.horas);
  assert.deepEqual(await dePaola(), [-4]);

  await marcar({ empleado: 'Carlos', fecha: '2027-01-17', tipo: 'desde', hora: '17:30', de_su_parte: true });
  await semanaDeCarlos();
  await db.execute({ sql: "UPDATE horarios SET estado = 'validado' WHERE centro = ?", args: [CM] });
  await alValidarSemana(db, SEMANA, CM, deps());
  assert.deepEqual(await dePaola(), [-4]);
  assert.equal((await mio()).length, 1);
});
