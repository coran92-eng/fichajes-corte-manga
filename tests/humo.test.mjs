import { test } from 'node:test';
import assert from 'node:assert/strict';

test('la API de horarios se carga sin errores', async () => {
  const mod = await import('../api/horarios.js');
  assert.equal(typeof mod.default, 'function');
});
