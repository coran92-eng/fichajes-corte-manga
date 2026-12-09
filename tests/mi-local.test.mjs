// Cada uno, en su local (Coran, 9 dic 2026: con el perfil de Paola R. salía Corte de Manga). El
// móvil coge al abrir el local que tiene ahora la persona, sin tener que volver a entrar.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { respuesta, peticion, crearEmpleados } from './ayuda.mjs';

const URL_BD = 'file:' + join(mkdtempSync(join(tmpdir(), 'mi-local-')), 'a.db');
process.env.TURSO_DATABASE_URL = URL_BD;
process.env.TURSO_AUTH_TOKEN = 'x';
process.env.QR_SECRET = 'qr-de-prueba';
process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';

const { emitirSesionEmpleado } = await import('../api/_tareas-lib.js');
const empleados = (await import('../api/empleados.js')).default;
const db = createClient({ url: URL_BD });
const yo = async (headers) => { const res = respuesta(); await empleados(peticion({ query: { recurso: 'yo' }, headers }), res); return res; };

before(async () => {
  await crearEmpleados(db, [['Paola R.', 'h1']]);
  await db.execute("UPDATE empleados SET centro = '' WHERE nombre = 'Paola R.'");
});

test('«yo»: la persona de la sesión, con el local que tiene ahora', async () => {
  const sesion = { 'x-sesion': emitirSesionEmpleado('Paola R.', 'h1') };
  assert.deepEqual((await yo(sesion)).body, { nombre: 'Paola R.', centro: '', rol: '' });
  await db.execute("UPDATE empleados SET centro = 'La Sastreria BCN' WHERE nombre = 'Paola R.'");
  assert.deepEqual((await yo(sesion)).body, { nombre: 'Paola R.', centro: 'La Sastreria BCN', rol: '' });
  assert.equal((await yo({})).statusCode, 401);
});
