/**
 * Identifica cada llamada a la API de la app.
 *
 * La API ya no enseña fichajes, horarios, correcciones ni la lista de
 * empleados a quien no diga quién es. En lugar de tocar cada fetch de cada
 * pantalla, esto añade a toda llamada a /api/ lo que el navegador ya sabe:
 *  - X-Auth-Token: sesión de encargado o gerencia (sessionStorage).
 *  - X-Sesion-Empleado: sesión del empleado en este móvil (localStorage).
 *  - X-Device-Id: el aparato (así el iPad del bar se reconoce como «el local»).
 * Si una pantalla ya pone alguna de estas cabeceras, se respeta la suya.
 * Se carga en el <head> de todas las páginas, antes que sus propios scripts.
 */
(function () {
    if (window.__apiClienteListo || typeof window.fetch !== 'function') return;
    window.__apiClienteListo = true;
    const original = window.fetch.bind(window);

    const leer = (almacen, clave) => { try { return almacen.getItem(clave) || ''; } catch { return ''; } };
    const sesionEmpleado = () => {
        try { return (JSON.parse(leer(localStorage, 'sesionEmpleado') || 'null') || {}).sesion || ''; } catch { return ''; }
    };
    const esDeLaApi = (url) => {
        try {
            const u = new URL(url, window.location.href);
            return u.origin === window.location.origin && u.pathname.startsWith('/api/');
        } catch { return false; }
    };

    window.fetch = function (recurso, opciones) {
        const url = typeof recurso === 'string' ? recurso : (recurso && recurso.url) || String(recurso);
        if (!esDeLaApi(url)) return original(recurso, opciones);
        const op = Object.assign({}, opciones || {});
        const cab = new Headers(op.headers || (recurso instanceof Request ? recurso.headers : undefined));
        const token = leer(sessionStorage, 'adminToken') || leer(sessionStorage, 'encargadoToken');
        if (token && !cab.has('X-Auth-Token')) cab.set('X-Auth-Token', token);
        const sesion = sesionEmpleado();
        if (sesion && !cab.has('X-Sesion-Empleado')) cab.set('X-Sesion-Empleado', sesion);
        const aparato = leer(localStorage, 'device_id');
        if (aparato && !cab.has('X-Device-Id')) cab.set('X-Device-Id', aparato);
        op.headers = cab;
        return original(recurso, op);
    };
})();
