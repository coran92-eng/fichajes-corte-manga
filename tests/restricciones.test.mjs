// Restricciones de gerencia: lo que marca gerencia es obligatorio para el motor (Coran, 9 dic 2026:
// «Carlos, la semana del 11, sí o sí no puede ir de tarde el domingo»).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, respuesta, peticion, crearEmpleados } from './ayuda.mjs';

process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.ADMIN_PASSWORD = 'adm';

const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { emitirSesionResponsable } = await import('../api/_tareas-lib.js');

const CM = 'Corte de Manga';
const LUNES = '2027-01-11';
const DOMINGO = '2027-01-17';
const ADM = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
const ENC = { 'x-auth-token': emitirSesionResponsable('ENCARGADO', 'enc') };
let db;

const llamar = async (req) => { const res = respuesta(); await atenderModulo(db, req, res, { ahora: () => Date.UTC(2026, 11, 9, 7) }); return res; };
const gestion = (method, query, headers = ADM, body = {}) => llamar(peticion({ method, query: { modulo: 'gestion', centro: CM, ...query }, headers, body }));
const marcar = (body, headers = ADM) => gestion('POST', { que: 'restriccion' }, headers, body);
const lista = async () => (await gestion('GET', { que: 'restricciones' })).body.restricciones;
const turno = (empleado, fecha, e, s, estado = 'pendiente') => db.execute({
  sql: `INSERT INTO horarios (empleado, centro, fecha, hora_entrada, hora_salida, semana, estado, creado_en, notas)
        VALUES (?, ?, ?, ?, ?, '2027-W02', ?, 1, 'auto')`,
  args: [empleado, CM, fecha, e, s, estado],
});
const peticionesDelCuadrante = async () => {
  const r = await llamar(peticion({ query: { modulo: 'cuadrante', centro: CM, lunes: LUNES }, headers: ADM }));
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  return r.body.peticiones;
};

beforeEach(async () => {
  db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Carlos', 'h1'], ['Paola', 'h2']]);
  for (const n of ['Carlos', 'Paola']) {
    await db.execute({ sql: "INSERT INTO horario_fichas (empleado, centro, areas, horas_contrato) VALUES (?, ?, 'sala', 40)", args: [n, CM] });
  }
});

test('solo gerencia marca restricciones; se guardan, se listan y se quitan', async () => {
  assert.equal((await marcar({ empleado: 'Carlos', fecha: DOMINGO, tipo: 'desde', hora: '15:00' }, ENC)).statusCode, 403);
  assert.equal((await gestion('GET', { que: 'restricciones' }, ENC)).statusCode, 403);

  const r = await marcar({ empleado: 'Carlos', fecha: DOMINGO, tipo: 'desde', hora: '15:00', nota: 'Lo hablado con él' });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.avisos, []);
  await marcar({ empleado: 'Paola', fecha: '2027-01-12', tipo: 'dia', hora: '10:00' });

  const l = await lista();
  assert.deepEqual(l.map((x) => [x.empleado, x.fecha, x.tipo, x.hora, x.nota]), [
    ['Paola', '2027-01-12', 'dia', '', ''],               // «todo el día» no guarda hora
    ['Carlos', DOMINGO, 'desde', '15:00', 'Lo hablado con él'],
  ]);

  assert.equal((await gestion('DELETE', { que: 'restriccion', id: l[0].id }, ENC)).statusCode, 403);
  assert.equal((await gestion('DELETE', { que: 'restriccion', id: l[0].id })).statusCode, 200);
  assert.deepEqual((await lista()).map((x) => x.empleado), ['Carlos']);
});

test('lo que no tiene sentido no se guarda', async () => {
  const mal = [
    [{ empleado: 'Carlos', fecha: DOMINGO, tipo: 'desde' }, /hora/i],
    [{ empleado: 'Carlos', fecha: DOMINGO, tipo: 'antes', hora: '25:00' }, /hora/i],
    [{ empleado: 'Carlos', fecha: DOMINGO, tipo: 'tarde' }, /tipo|qué/i],
    [{ empleado: 'Carlos', fecha: '17/01/2027', tipo: 'dia' }, /fecha/i],
    [{ empleado: 'Nadie', fecha: DOMINGO, tipo: 'dia' }, /ficha|equipo/i],
  ];
  for (const [cuerpo, error] of mal) {
    const r = await marcar(cuerpo);
    assert.equal(r.statusCode, 400, JSON.stringify(cuerpo));
    assert.match(r.body.error, error);
  }
  assert.deepEqual(await lista(), []);
});

test('si la semana ya está generada y su turno choca, lo dice al guardarla', async () => {
  await db.execute({ sql: "INSERT INTO horario_semanas (centro, lunes, abre_en, cierra_en, estado) VALUES (?, ?, 0, 1, 'generada')", args: [CM, LUNES] });
  await turno('Carlos', DOMINGO, '12:00', '20:00');
  const r = await marcar({ empleado: 'Carlos', fecha: DOMINGO, tipo: 'desde', hora: '15:00' });
  assert.equal(r.statusCode, 200);
  const avisos = r.body.avisos.join(' ');
  assert.match(avisos, /ya está generada/);
  assert.match(avisos, /12:00–20:00/);
  // Sin choque, solo el aviso de la semana generada.
  const r2 = await marcar({ empleado: 'Paola', fecha: DOMINGO, tipo: 'antes', hora: '17:00' });
  assert.equal(r2.body.avisos.length, 1);
});

test('en el cuadrante, gerencia ve las restricciones con las peticiones: obligatorias y si se han cumplido', async () => {
  await marcar({ empleado: 'Carlos', fecha: DOMINGO, tipo: 'desde', hora: '15:00' });
  await marcar({ empleado: 'Paola', fecha: '2027-01-12', tipo: 'antes', hora: '17:00' });
  await turno('Carlos', DOMINGO, '12:00', '20:00');
  await turno('Paola', '2027-01-12', '17:00', '23:30');

  let p = await peticionesDelCuadrante();
  const de = (lista, quien) => lista.find((x) => x.empleado === quien);
  assert.deepEqual(
    (({ tipo, hora, obligatoria, estado, tiene }) => ({ tipo, hora, obligatoria, estado, tiene }))(de(p, 'Carlos')),
    { tipo: 'no_desde', hora: '15:00', obligatoria: true, estado: 'no_cumplida', tiene: '12:00–20:00' },
  );
  assert.equal(de(p, 'Paola').estado, 'cumplida');
  assert.equal(p[0].empleado, 'Carlos', 'las no cumplidas, primero');

  // Se arregla a mano: entra a las 10:00 y sale a las 15:00 → cumplida. Sin turno ese día, también.
  await db.execute("UPDATE horarios SET hora_entrada = '10:00', hora_salida = '15:00' WHERE empleado = 'Carlos'");
  assert.equal(de(await peticionesDelCuadrante(), 'Carlos').estado, 'cumplida');
  await db.execute("DELETE FROM horarios WHERE empleado = 'Carlos'");
  p = await peticionesDelCuadrante();
  assert.deepEqual([de(p, 'Carlos').estado, de(p, 'Carlos').tiene], ['cumplida', 'Libre']);
});
