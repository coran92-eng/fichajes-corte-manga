// La app se pone al día sola (Coran, 9 dic 2026: «tener a la gente en la última versión siempre»).
// sw-update.js recarga en cuanto hay versión nueva y es seguro; si no, enseña la barra y espera.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const RAIZ = new URL('..', import.meta.url);
const leer = (f) => readFileSync(new URL(f, RAIZ), 'utf8');

// Se carga sin service worker ni document: solo expone las funciones puras.
const ctx = vm.createContext({ window: {}, navigator: {} });
vm.runInContext(leer('sw-update.js'), ctx);
const { decidir, versionDe } = ctx.window.__actualizarApp;

const tranquila = { soloActualizar: false, visible: true, quietoMs: 10 * 60_000, editando: false, ventanaAbierta: false, aMedias: false, recargadaHaceMs: null };

test('al volver a la app sin tocar nada todavía: se recarga ya', () => {
  assert.equal(decidir(tranquila), 'recargar');
});

test('con la app en segundo plano: se recarga (no lo ve nadie)', () => {
  assert.equal(decidir({ ...tranquila, visible: false, quietoMs: 0 }), 'recargar');
});

test('alguien tocando la pantalla, escribiendo o con una ventana abierta: barra y esperar', () => {
  assert.equal(decidir({ ...tranquila, quietoMs: 5_000 }), 'barra');
  assert.equal(decidir({ ...tranquila, editando: true }), 'barra');
  assert.equal(decidir({ ...tranquila, ventanaAbierta: true }), 'barra');
  assert.equal(decidir({ ...tranquila, quietoMs: 31_000 }), 'recargar');
});

test('algo escrito a medias nunca se pierde: ni en segundo plano', () => {
  assert.equal(decidir({ ...tranquila, aMedias: true }), 'barra');
  assert.equal(decidir({ ...tranquila, aMedias: true, visible: false }), 'barra');
});

test('nunca dos recargas automáticas seguidas (si algo fallase, no entra en bucle)', () => {
  assert.equal(decidir({ ...tranquila, recargadaHaceMs: 30_000 }), 'barra');
  assert.equal(decidir({ ...tranquila, recargadaHaceMs: 3 * 60_000 }), 'recargar');
  assert.equal(decidir({ ...tranquila, soloActualizar: true, recargadaHaceMs: 30_000 }), 'barra');
});

test('el iPad del código (SW_ACTUALIZA_SOLO) se recarga aunque parezca ocupado', () => {
  assert.equal(decidir({ ...tranquila, soloActualizar: true, quietoMs: 0, ventanaAbierta: true }), 'recargar');
});

test('la versión es la CACHE_NAME de sw.js', () => {
  assert.match(versionDe(leer('sw.js')), /^fichaje-v\d+$/);
  assert.equal(versionDe('const CACHE_NAME = "fichaje-v99";'), 'fichaje-v99');
  assert.equal(versionDe('<html>Offline</html>'), null);
});

test('todas las pantallas cargan sw-update.js (Hoy, Equipo, Horas… también)', () => {
  const faltan = readdirSync(new URL('.', RAIZ))
    .filter((f) => f.endsWith('.html'))
    .filter((f) => !/<script[^>]+src="\/?sw-update\.js"/.test(leer(f)));
  assert.deepEqual(faltan, []);
});

test('quien más registra el service worker lo hace igual (sin caché de sw.js)', () => {
  for (const f of readdirSync(new URL('.', RAIZ)).filter((x) => x.endsWith('.js'))) {
    for (const m of leer(f).matchAll(/serviceWorker\.register\(([^)]*)\)/g)) {
      assert.match(m[1], /updateViaCache:\s*'none'/, `${f}: ${m[0]}`);
    }
  }
});
