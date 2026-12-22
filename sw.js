const CACHE_NAME = 'fichaje-v79';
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
  '/app.js?v=31',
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

// Interceptar peticiones — estrategia network-first:
// siempre intenta la red (para servir la última versión tras cada deploy)
// y solo usa la caché como respaldo cuando no hay conexión.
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

  event.respondWith(
    fetch(event.request)
      .then(response => {
        // Guardar una copia fresca en caché para uso offline
        if (response && response.status === 200 && response.type === 'basic') {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then(cache => {
            cache.put(event.request, responseToCache);
          });
        }
        return response;
      })
      .catch(() => {
        // Sin conexión: servir desde caché si existe
        return caches.match(event.request).then(cached => {
          if (cached) return cached;
          return new Response('Offline - Por favor, verifica tu conexión', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: new Headers({ 'Content-Type': 'text/plain' })
          });
        });
      })
  );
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
