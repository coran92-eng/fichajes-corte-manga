// La sesión de gerencia y de encargado no se pierde al cerrar la app (Coran, 9 dic 2026: «que la
// sesión no se cerrase cada vez que la cierres»). El servidor ya la daba por buena 30 días; el
// navegador la guardaba en sessionStorage, que se borra al cerrar la app. Ahora se guarda también
// en localStorage y se recupera al abrir, salvo en el iPad del local, que es de todos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const RAIZ = new URL('..', import.meta.url);
const leer = (f) => readFileSync(new URL(f, RAIZ), 'utf8');
const DIA = 24 * 3600_000;

function almacen(inicial = {}) {
  const m = new Map(Object.entries(inicial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    get datos() { return Object.fromEntries(m); },
  };
}

/** Carga api-cliente.js como en una página: con su localStorage y un sessionStorage vacío (app recién abierta). */
function abrirPagina({ local = {}, sesion = {} } = {}) {
  const localStorage = local.getItem ? local : almacen(local);
  const sessionStorage = almacen(sesion);
  const window = { fetch: async () => ({}), location: { href: 'https://x/hoy.html' } };
  const ctx = vm.createContext({ window, localStorage, sessionStorage, Headers: class {}, URL, Date, JSON, Number, String });
  window.localStorage = localStorage; window.sessionStorage = sessionStorage;
  vm.runInContext(leer('api-cliente.js'), ctx);
  return { window, localStorage, sessionStorage };
}

const testigo = (dias = 0, partes = 3) => ['ADMIN', String(Date.now() - dias * DIA), 'firma', ...(partes === 4 ? ['7'] : [])].join('.');

test('al entrar se guarda, y al volver a abrir la app se recupera sin pedir el PIN', () => {
  const a = abrirPagina();
  const t = testigo(0, 4);
  a.window.SesionGestion.guardar({ adminToken: t });
  assert.equal(a.sessionStorage.getItem('adminToken'), t);
  // Se cierra la app: sessionStorage vacío, localStorage igual.
  const b = abrirPagina({ local: a.localStorage });
  assert.equal(b.sessionStorage.getItem('adminToken'), t);
  assert.equal(b.window.SesionGestion.hay(), 'admin');
});

test('encargado: también se recupera, con su nombre', () => {
  const a = abrirPagina();
  const t = testigo().replace('ADMIN', 'ENCARGADO');
  a.window.SesionGestion.guardar({ encargadoToken: t, encargadoNombre: 'Albert' });
  const b = abrirPagina({ local: a.localStorage });
  assert.equal(b.sessionStorage.getItem('encargadoToken'), t);
  assert.equal(b.sessionStorage.getItem('encargadoNombre'), 'Albert');
  assert.equal(b.window.SesionGestion.hay(), 'encargado');
});

test('cerrar sesión la borra de los dos sitios: al volver a abrir, no hay sesión', () => {
  const a = abrirPagina();
  a.window.SesionGestion.guardar({ adminToken: testigo() });
  a.window.SesionGestion.cerrar();
  assert.equal(a.sessionStorage.getItem('adminToken'), null);
  const b = abrirPagina({ local: a.localStorage });
  assert.equal(b.sessionStorage.getItem('adminToken'), null);
  assert.equal(b.window.SesionGestion.hay(), '');
});

test('en el iPad del local no se guarda: es una pantalla de todos', () => {
  const a = abrirPagina({ local: { dispositivoDeConfianza: '1' } });
  a.window.SesionGestion.guardar({ adminToken: testigo() });
  assert.ok(a.sessionStorage.getItem('adminToken'), 'mientras está abierta, sí vale');
  assert.equal(a.localStorage.getItem('sesionGestion'), null);
  // Y si quedó guardada de antes de marcarlo como iPad del local, no se recupera y se borra.
  const b = abrirPagina({ local: { dispositivoDeConfianza: '1', sesionGestion: JSON.stringify({ adminToken: testigo() }) } });
  assert.equal(b.sessionStorage.getItem('adminToken'), null);
  assert.equal(b.localStorage.getItem('sesionGestion'), null);
});

test('pasados los 30 días que la acepta el servidor, no se recupera', () => {
  const b = abrirPagina({ local: { sesionGestion: JSON.stringify({ adminToken: testigo(31) }) } });
  assert.equal(b.sessionStorage.getItem('adminToken'), null);
  assert.equal(b.localStorage.getItem('sesionGestion'), null);
  const c = abrirPagina({ local: { sesionGestion: JSON.stringify({ adminToken: testigo(29) }) } });
  assert.ok(c.sessionStorage.getItem('adminToken'));
});

test('lo guardado roto no rompe la página', () => {
  const b = abrirPagina({ local: { sesionGestion: '{no es json' } });
  assert.equal(b.sessionStorage.getItem('adminToken'), null);
  assert.equal(typeof b.window.fetch, 'function');
});

test('nadie más escribe ni borra la sesión a mano: todo pasa por SesionGestion', () => {
  const ficheros = readdirSync(new URL('.', RAIZ)).filter((f) => /\.(js|html)$/.test(f) && f !== 'api-cliente.js');
  const malos = [];
  for (const f of ficheros) {
    const s = leer(f);
    if (/sessionStorage\.(setItem|removeItem)\(\s*['"](adminToken|encargadoToken|encargadoNombre)['"]/.test(s)) malos.push(f);
  }
  assert.deepEqual(malos, [], 'escriben o borran la sesión sin pasar por SesionGestion');
});

test('api-cliente.js va antes que cualquier otro script en las páginas que usan la sesión', () => {
  const paginas = readdirSync(new URL('.', RAIZ)).filter((f) => f.endsWith('.html'));
  const malas = [];
  for (const f of paginas) {
    const s = leer(f);
    if (!/adminToken|encargadoToken|auth-cliente\.js|nav-gerencia\.js/.test(s)) continue;
    const primero = (s.match(/<script[^>]*>/) || [''])[0];
    if (!primero.includes('api-cliente.js')) malas.push(f);
  }
  assert.deepEqual(malas, []);
});
