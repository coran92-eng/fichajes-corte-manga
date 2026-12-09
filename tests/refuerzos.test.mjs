// Día especial con refuerzo (Coran, 9 dic 2026: «el 6 de enero, mañana fuerte y por la tarde el
// refuerzo de un extra»). El motor ya sabía sumar refuerzos; faltaba poder ponerlos desde la app.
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

const ADM = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
let db;
const llamar = async (req) => { const res = respuesta(); await atenderModulo(db, req, res, {}); return res; };
const poner = (body) => llamar(peticion({ method: 'PUT', query: { modulo: 'gestion', que: 'especial' }, headers: ADM, body }));
const guardado = async (fecha) => {
  const f = (await db.execute({ sql: 'SELECT plantilla, refuerzos, notas FROM horario_especiales WHERE fecha = ?', args: [fecha] })).rows[0];
  return f && { plantilla: f.plantilla, notas: f.notas, refuerzos: JSON.parse(f.refuerzos) };
};

beforeEach(async () => {
  db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  await crearEmpleados(db, [['Paola', 'h1']]);
});

test('el refuerzo se guarda en franjas, como lo lee el motor (17:00 → 19, 23:00 → 31; 01:30 → 36)', async () => {
  const r = await poner({ fecha: '2027-01-06', plantilla: 'D', notas: 'Reyes',
    refuerzos: [{ area: 'sala', desde: '17:00', hasta: '23:00', personas: 1 }, { area: 'cocina', desde: '23:00', hasta: '01:30', personas: 1 }] });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.deepEqual(await guardado('2027-01-06'), { plantilla: 'D', notas: 'Reyes', refuerzos: [
    { desde: 19, hasta: 31, area: 'sala', personas: 1 },
    { desde: 31, hasta: 36, area: 'cocina', personas: 1 },
  ] });
  // Una hora que no cae en media hora se redondea hacia fuera: el refuerzo cubre todo lo pedido.
  await poner({ fecha: '2027-01-06', plantilla: 'D', notas: 'Reyes', refuerzos: [{ area: 'sala', desde: '17:15', hasta: '22:45', personas: 2 }] });
  assert.deepEqual((await guardado('2027-01-06')).refuerzos, [{ desde: 19, hasta: 31, area: 'sala', personas: 2 }]);
});

test('sin «refuerzos» en la petición, los que había se quedan; con una lista vacía, se quitan', async () => {
  await poner({ fecha: '2027-01-06', plantilla: 'D', refuerzos: [{ area: 'sala', desde: '17:00', hasta: '23:00', personas: 1 }] });
  await poner({ fecha: '2027-01-06', plantilla: 'S', notas: 'Reyes' });
  assert.deepEqual(await guardado('2027-01-06'), { plantilla: 'S', notas: 'Reyes', refuerzos: [{ desde: 19, hasta: 31, area: 'sala', personas: 1 }] });
  await poner({ fecha: '2027-01-06', plantilla: 'S', notas: 'Reyes', refuerzos: [] });
  assert.deepEqual((await guardado('2027-01-06')).refuerzos, []);
});

test('lo que no tiene sentido no se guarda', async () => {
  const mal = [
    [{ area: 'barra', desde: '17:00', hasta: '23:00', personas: 1 }, /sala o cocina/i],
    [{ area: 'sala', desde: '23:00', hasta: '17:00', personas: 1 }, /antes/i],
    [{ area: 'sala', desde: '06:00', hasta: '09:00', personas: 1 }, /07:30/],
    [{ area: 'sala', desde: '22:00', hasta: '03:00', personas: 1 }, /01:30/],
    [{ area: 'sala', desde: '17:00', hasta: '23:00', personas: 0 }, /personas/i],
    [{ area: 'sala', desde: '17h', hasta: '23:00', personas: 1 }, /HH:MM/],
  ];
  for (const [ref, error] of mal) {
    const r = await poner({ fecha: '2027-01-06', plantilla: 'D', refuerzos: [ref] });
    assert.equal(r.statusCode, 400, JSON.stringify(ref));
    assert.match(r.body.error, error);
  }
  assert.equal(await guardado('2027-01-06'), undefined);
});
