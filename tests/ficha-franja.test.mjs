// La ficha guarda «Solo tardes» / «Solo mañanas» (obligatorio para el motor) además de la preferencia.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseDePrueba, respuesta, peticion } from './ayuda.mjs';

process.env.AUTH_SECRET = 'auth-de-prueba';
process.env.ADMIN_PASSWORD = 'adm';
process.env.ENCARGADO_PASSWORD = 'enc';
process.env.QR_SECRET = 'qr-de-prueba';

const { prepararEsquemaHorarios } = await import('../api/_horarios-esquema.js');
const { atenderModulo } = await import('../api/_horarios-modulos.js');
const { emitirSesionResponsable } = await import('../api/_tareas-lib.js');

test('la ficha acepta «solo_tarde» y «solo_manana», y descarta lo que no conoce', async () => {
  const db = baseDePrueba();
  await prepararEsquemaHorarios(db, { forzar: true });
  const adm = { 'x-auth-token': emitirSesionResponsable('ADMIN', 'adm') };
  const guardar = async (preferencia) => {
    const res = respuesta();
    await atenderModulo(db, peticion({ method: 'PUT', query: { modulo: 'gestion', que: 'ficha' }, headers: adm,
      body: { empleado: 'Cyrus', centro: 'Corte de Manga', areas: 'cocina', horas_contrato: 20, preferencia } }), res, {});
    assert.equal(res.statusCode, 200);
    return (await db.execute("SELECT preferencia FROM horario_fichas WHERE empleado = 'Cyrus'")).rows[0].preferencia;
  };
  assert.equal(await guardar('solo_tarde'), 'solo_tarde');
  assert.equal(await guardar('solo_manana'), 'solo_manana');
  assert.equal(await guardar('tarde'), 'tarde');
  assert.equal(await guardar('tardes'), '');
});
