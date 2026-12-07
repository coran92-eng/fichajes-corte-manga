import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { respuesta, peticion } from './ayuda.mjs';

// La función de Vercel de verdad, con una base sqlite: `?modulo=` llega a los módulos nuevos
// y lo de siempre sigue igual.
process.env.TURSO_DATABASE_URL = 'file:' + join(mkdtempSync(join(tmpdir(), 'api-')), 'a.db');
process.env.TURSO_AUTH_TOKEN = 'x';
const { default: handler } = await import('../api/horarios.js');

test('?modulo= va a los módulos nuevos', async () => {
  const res = respuesta();
  await handler(peticion({ query: { modulo: 'mis-dias' } }), res);
  assert.equal(res.statusCode, 401);
});

test('sin ?modulo= la API de horarios responde como siempre', async () => {
  const res = respuesta();
  await handler(peticion({ query: { resumen: 'semanas' } }), res);
  assert.equal(res.statusCode, 200);
});
