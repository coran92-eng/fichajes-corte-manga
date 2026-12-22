// Los iconos van en vendor/lucide.js, solo los que se usan: si falta uno, sale un hueco.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const RAIZ = new URL('..', import.meta.url);
const leer = (f) => readFileSync(new URL(f, RAIZ), 'utf8');

test('todos los iconos que se piden están en vendor/lucide.js', () => {
  const usados = new Set();
  for (const f of readdirSync(RAIZ).filter((f) => /\.(html|js)$/.test(f))) {
    const t = leer(f);
    for (const m of t.matchAll(/data-lucide="([a-z0-9-]+)"/g)) usados.add(m[1]);
    for (const m of t.matchAll(/setAttribute\('data-lucide', [^?]+\? '([a-z0-9-]+)' : '([a-z0-9-]+)'\)/g)) usados.add(m[1]).add(m[2]);
    for (const m of t.matchAll(/tarjeta\('[a-z]*', '([a-z0-9-]+)'/g)) usados.add(m[1]);
  }
  const hay = new Set([...leer('vendor/lucide.js').matchAll(/^ {8}'([a-z0-9-]+)':/gm)].map((m) => m[1]));
  assert.ok(usados.size > 30);
  assert.deepEqual([...usados].filter((n) => !hay.has(n)), []);
});

test('ninguna página carga lucide de fuera', () => {
  assert.deepEqual(readdirSync(RAIZ).filter((f) => f.endsWith('.html') && /unpkg\.com\/lucide/.test(leer(f))), []);
});
