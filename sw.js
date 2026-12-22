const CACHE_NAME = 'fichaje-v81';
const urlsToCache = [
  '/',
  '/index.html',
  '/admin.html',
  '/manifest.json',
  // Identifica cada llamada a la API: sin él, las pantallas no ven datos.
  '/api-cliente.js',
  '/turno-olvidado.js',
  // Lo demás que la pantalla de fichar necesita para arrancar sin cobertura. La dirección de app.js
  // va con su ?v= tal cual la pide index.html (tests/precache.test.mjs lo comprueba).
  '/app.js?v=33',
  '/estado-fichaje.js?v=1',
  '/vendor/lucide.js',
  '/inicio-equipo.js',
  '/sw-update.js',
  '/config.json',
  // La pantalla del código vive encendida en el bar: se guarda junto con su
  // generador para que una caída de red no deje al equipo sin poder fichar.
  '/qr.html',
  '/vendor/qr.mjs',
  // El lector de QR de la app (iPhone no trae uno propio).
  '/vendor/jsqr.js'
];

// Instalar service worker
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => {
        return cache.addAll(urlsToCache);
      })
      .catch(err => {
        console.log('Cache install error:', err);
      })
  );
  self.skipWaiting();
});

// Activar service worker
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(cacheName => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Interceptar peticiones — primero la red (para servir la última versión tras cada deploy) y la
// caché como respaldo cuando no hay conexión, o cuando la página o sus scripts tardan demasiado:
// con un hilo de señal la petición no falla, se queda colgada, y la pantalla de fichar no abre.
const ESPERA_RED_MS = 4000;
// Pestañas cuya página salió de la caché: sus scripts salen de ahí también, para no juntar una
// página vieja con código nuevo. (Al revés no puede pasar: lo que cambia va con otro ?v=.)
const desdeCache = new Set();

// Una página no se guarda sin los archivos con ?v= que pide: sin cobertura no arrancaría.
async function guardarDependencias(cache, base, texto) {
  for (const [, ref] of texto.matchAll(/(?:<script[^>]+src=|\bfrom |\bimport )["']([^"']+\?v=[^"']+)["']/g)) {
    const url = new URL(ref, base).href;
    if (await cache.match(url)) continue;
    const r = await fetch(url);
    if (!r.ok) throw new Error(url);
    await guardarDependencias(cache, url, await r.clone().text());
    await cache.put(url, r);
  }
}

async function responder(event) {
  const peticion = event.request;
  const url = new URL(peticion.url);
  const esPagina = peticion.mode === 'navigate';
  const esCodigo = esPagina || peticion.destination === 'script' || peticion.destination === 'style'
    || url.pathname === '/config.json';
  const cache = await caches.open(CACHE_NAME);
  // Las páginas se abren a veces con ?centro= o ?qr=: vale la copia sin ellos.
  const copiaGuardada = async () => (await caches.match(peticion))
    || (esPagina ? await caches.match(url.origin + url.pathname) : undefined);

  if (!esPagina && esCodigo && desdeCache.has(event.clientId)) {
    const copia = await copiaGuardada();
    if (copia) return copia;
  }

  const red = fetch(peticion);
  // Guardar la copia fresca sigue aunque ya se haya contestado con la vieja.
  event.waitUntil(red.then(async (r) => {
    if (r.status !== 200 || r.type !== 'basic') return;
    const copia = r.clone();
    if (esPagina) await guardarDependencias(cache, peticion.url, await copia.clone().text());
    await cache.put(peticion, copia);
  }).catch(() => {}));

  const copia = await copiaGuardada();
  if (copia) {
    let reloj;
    const tarde = new Promise((ok) => { if (esCodigo) reloj = setTimeout(ok, ESPERA_RED_MS, null); });
    const r = await Promise.race([red.catch(() => null), tarde]);
    clearTimeout(reloj);
    if (r) return r;
    if (esPagina && event.resultingClientId) desdeCache.add(event.resultingClientId);
    return copia;
  }
  return red.catch(() => new Response('Offline - Por favor, verifica tu conexión', {
    status: 503,
    statusText: 'Service Unavailable',
    headers: new Headers({ 'Content-Type': 'text/plain' })
  }));
}

self.addEventListener('fetch', event => {
  // Las llamadas a la API siempre van a la red, nunca a caché. config.json sí
  // se guarda (primero la red): sin él, la pantalla de fichar no arranca sin
  // cobertura, y entonces no se puede guardar el fichaje para mandarlo luego.
  if (event.request.url.includes('/api/')) {
    return;
  }

  // Solo cachear GET requests
  if (event.request.method !== 'GET') {
    return;
  }

  event.respondWith(responder(event));
});

// Avisos del horario (plazo abierto, horario publicado…) — ver api/_push.js.
self.addEventListener('push', event => {
  let datos = {};
  try { datos = event.data ? event.data.json() : {}; } catch { datos = { titulo: event.data && event.data.text() }; }
  const titulo = datos.titulo || 'Corte de Manga';
  event.waitUntil(self.registration.showNotification(titulo, {
    body: datos.cuerpo || '',
    icon: '/icono-192.png',
    // Android pinta el badge como silueta: tiene que ser blanco sobre transparente.
    badge: '/icono-aviso.png',
    data: { url: datos.url || '/' },
  }));
});

// Al tocar el aviso: abre la app en la pantalla que toca (o la trae al frente si ya está abierta).
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ventanas => {
      for (const v of ventanas) {
        if ('focus' in v) { v.navigate(url); return v.focus(); }
      }
      return self.clients.openWindow(url);
    })
  );
});
