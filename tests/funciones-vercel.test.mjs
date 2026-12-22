// Lo que en local funciona y en Vercel tumba la función entera (22 dic 2026: fichar dio 500 en producción).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const raiz = new URL('../', import.meta.url);
const lee = (r) => readFileSync(new URL(r, raiz), 'utf8');
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('ninguna función de api/ usa import.meta ni await suelto: Vercel las convierte a CommonJS', () => {
  assert.notEqual(JSON.parse(lee('package.json')).type, 'module', 'si pasa a módulo, revisar esta prueba');
  for (const f of readdirSync(new URL('api/', raiz)).filter((x) => x.endsWith('.js'))) {
    const s = sinComentarios(lee(`api/${f}`));
    assert.ok(!/import\.meta/.test(s), `api/${f} usa import.meta`);
    assert.ok(!/^await\s/m.test(s), `api/${f} usa await fuera de una función`);
  }
});

test('los locales de api/fichajes.js son los de config.json', () => {
  const lista = lee('api/fichajes.js').match(/const CENTROS_APP = (\[[^\]]*\]);/)[1].replace(/'/g, '"');
  assert.deepEqual(JSON.parse(lista), JSON.parse(lee('config.json')).centros);
});
