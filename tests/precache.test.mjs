// Sin cobertura, la pantalla de fichar tiene que arrancar desde la caché recién instalada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const RAIZ = new URL('..', import.meta.url);
const leer = (f) => readFileSync(new URL(f, RAIZ), 'utf8');
const lista = [...leer('sw.js').match(/urlsToCache = \[([\s\S]*?)\];/)[1].matchAll(/^\s*'([^']+)'/gm)].map((m) => m[1]);

test('todos los scripts locales de index.html y config.json están en la precarga', () => {
  const scripts = [...leer('index.html').matchAll(/<script[^>]+src="([^"]+)"/g)]
    .map((m) => m[1]).filter((s) => !s.startsWith('http')).map((s) => '/' + s.replace(/^\//, ''));
  assert.deepEqual([...scripts, '/config.json'].filter((s) => !lista.includes(s)), []);
});

test('todo lo que se precarga existe (un solo fallo tumba la instalación entera)', () => {
  const faltan = lista.filter((u) => u !== '/' && !existsSync(new URL('.' + u.split('?')[0], RAIZ)));
  assert.deepEqual(faltan, []);
});
