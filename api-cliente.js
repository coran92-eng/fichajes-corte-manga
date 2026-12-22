/**
 * Identifica cada llamada a la API de la app.
 *
 * La API ya no enseña fichajes, horarios, correcciones ni la lista de
 * empleados a quien no diga quién es. En lugar de tocar cada fetch de cada
 * pantalla, esto añade a toda llamada a /api/ lo que el navegador ya sabe:
 *  - X-Auth-Token: sesión de encargado o gerencia (sessionStorage).
 *  - X-Sesion-Empleado: sesión del empleado en este móvil (localStorage).
 *  - X-Device-Id y X-Aparato: el aparato y su testigo firmado (así el iPad del bar se reconoce como «el
 *    local»). El testigo llega en la cabecera X-Aparato-Nuevo de una respuesta y se guarda aquí.
 * La sesión del empleado caduca si no se usa: con más de 7 días, aquí se cambia por una nueva.
 * Si una pantalla ya pone alguna de estas cabeceras, se respeta la suya.
 * Se carga en el <head> de todas las páginas, antes que sus propios scripts.
 */

/**
 * Sesión de gerencia y de encargado que no se pierde al cerrar la app (Coran, 9 dic 2026).
 *
 * El servidor ya da la sesión por buena 30 días (api/_tareas-lib.js), pero el navegador la
 * guardaba solo en sessionStorage, que se borra al cerrar la app: había que volver a poner el
 * PIN cada vez, y al abrir un aviso con la app cerrada salía la pantalla de correo y contraseña.
 * Ahora se guarda también en localStorage y se recupera aquí, antes que cualquier otro script,
 * así que el resto de pantallas siguen leyendo sessionStorage como siempre.
 *
 * En el iPad del local no se guarda: es una pantalla de todos.
 * Para quitarla a distancia: «Desactivar» o «Nuevo PIN» en la cuenta (Hoy → Cuentas de gerencia);
 * la de gerencia principal, cambiando ADMIN_PASSWORD en Vercel.
 */
(function () {
    if (window.SesionGestion) return;
    const CLAVES = ['adminToken', 'encargadoToken', 'encargadoNombre'];
    const GUARDADA = 'sesionGestion';
    const VIGENCIA_MS = 30 * 24 * 60 * 60 * 1000;   // la misma que SESSION_MAX_EDAD_MS del servidor

    const esIpadDelLocal = () => { try { return localStorage.getItem('dispositivoDeConfianza') === '1'; } catch { return false; } };
    const emitida = (testigo) => Number(String(testigo || '').split('.')[1]) || 0;

    function copiarALocal() {
        if (esIpadDelLocal()) { localStorage.removeItem(GUARDADA); return; }
        const copia = {};
        for (const k of CLAVES) { const v = sessionStorage.getItem(k); if (v) copia[k] = v; }
        if (copia.adminToken || copia.encargadoToken) localStorage.setItem(GUARDADA, JSON.stringify(copia));
        else localStorage.removeItem(GUARDADA);
    }

    /** Al entrar: guarda lo que se pase ({ adminToken, encargadoToken, encargadoNombre }). */
    function guardar(datos) {
        try {
            for (const k of CLAVES) {
                if (!(k in (datos || {}))) continue;
                if (datos[k]) sessionStorage.setItem(k, datos[k]); else sessionStorage.removeItem(k);
            }
            copiarALocal();
        } catch { /* sin almacenamiento: vale mientras la app esté abierta */ }
    }

    /** Salir, o sesión que el servidor ya no acepta: fuera de los dos sitios. */
    function cerrar() {
        try { for (const k of CLAVES) sessionStorage.removeItem(k); } catch { /* nada */ }
        try { localStorage.removeItem(GUARDADA); } catch { /* nada */ }
    }

    /** 'admin', 'encargado' o '' según la sesión que haya ahora. */
    function hay() {
        try {
            if (sessionStorage.getItem('adminToken')) return 'admin';
            if (sessionStorage.getItem('encargadoToken')) return 'encargado';
        } catch { /* nada */ }
        return '';
    }

    // Al abrir: si la app se cerró, sessionStorage viene vacío; se recupera la guardada.
    try {
        if (esIpadDelLocal()) localStorage.removeItem(GUARDADA);
        else if (!hay()) {
            const crudo = localStorage.getItem(GUARDADA);
            if (crudo) {
                let d = null;
                try { d = JSON.parse(crudo); } catch { d = null; }
                const testigo = d && (d.adminToken || d.encargadoToken);
                if (!testigo || Date.now() - emitida(testigo) > VIGENCIA_MS) {
                    localStorage.removeItem(GUARDADA);
                } else {
                    for (const k of CLAVES) if (d[k]) sessionStorage.setItem(k, d[k]);
                }
            }
        }
    } catch { /* sin almacenamiento: se entra como siempre */ }

    window.SesionGestion = { guardar, cerrar, hay };
})();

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

    // Solo se le pide testigo al servidor si aquí se puede guardar.
    const puedeGuardar = () => {
        try { localStorage.setItem('aparato_prueba', '1'); localStorage.removeItem('aparato_prueba'); return true; } catch { return false; }
    };

    /** Uno por local: el nuevo sustituye al que hubiera de ese mismo. */
    function guardarTestigo(t) {
        if (!t) return;
        const local = (x) => x.split('.')[0];
        const otros = leer(localStorage, 'aparato').split(',').filter((x) => x && local(x) !== local(t));
        try {
            localStorage.setItem('aparato', otros.concat(t).join(','));
            // El identificador pasa a ser el nuevo: si hubiera que volver a la versión anterior de la app,
            // que solo mira X-Device-Id, el iPad seguiría reconocido. Aquí, sin testigo, no vale nada.
            localStorage.setItem('device_id', t.split('.')[1]);
        } catch { /* se pedirá otra vez */ }
    }

    const SESION_SIN_FECHA = Date.parse('2026-12-22T00:00:00Z');   // las de antes no caducaban
    let ultimoIntento = 0;
    function renovarSesion() {
        const vieja = sesionEmpleado();
        const emitida = Number(vieja.split('.')[1]) || 0;
        if (!vieja || (emitida >= SESION_SIN_FECHA && Date.now() - emitida <= 7 * 86400000)) return;
        if (Date.now() - ultimoIntento < 10 * 60000) return;
        ultimoIntento = Date.now();
        original('/api/auth?rol=renovar', { headers: { 'X-Sesion-Empleado': vieja }, cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
                if (!d || !d.sesion) return;
                // Solo si sigue siendo la misma: entretanto puede haber salido o entrado otra persona.
                const g = JSON.parse(leer(localStorage, 'sesionEmpleado') || 'null');
                if (g && g.sesion === vieja) localStorage.setItem('sesionEmpleado', JSON.stringify(Object.assign(g, { sesion: d.sesion })));
            })
            .catch(() => { /* sin red: otro día */ });
    }

    window.fetch = function (recurso, opciones) {
        const url = typeof recurso === 'string' ? recurso : (recurso && recurso.url) || String(recurso);
        if (!esDeLaApi(url)) return original(recurso, opciones);
        renovarSesion();
        const op = Object.assign({}, opciones || {});
        const cab = new Headers(op.headers || (recurso instanceof Request ? recurso.headers : undefined));
        const token = leer(sessionStorage, 'adminToken') || leer(sessionStorage, 'encargadoToken');
        if (token && !cab.has('X-Auth-Token')) cab.set('X-Auth-Token', token);
        const sesion = sesionEmpleado();
        if (sesion && !cab.has('X-Sesion-Empleado')) cab.set('X-Sesion-Empleado', sesion);
        const aparato = leer(localStorage, 'device_id');
        if (aparato && !cab.has('X-Device-Id')) cab.set('X-Device-Id', aparato);
        const testigos = leer(localStorage, 'aparato');
        if (testigos && !cab.has('X-Aparato')) cab.set('X-Aparato', testigos);
        if (puedeGuardar()) cab.set('X-Aparato-Acepta', '1');
        op.headers = cab;
        return original(recurso, op).then((r) => {
            guardarTestigo(r && r.headers && r.headers.get('X-Aparato-Nuevo'));
            return r;
        });
    };
})();

/** La pantalla de gerencia de la que se echó a alguien al caducar su sesión (sesion-volver.js), una sola vez. */
window.paginaDeVuelta = function () {
    let v = '';
    try { v = sessionStorage.getItem('volverA') || ''; sessionStorage.removeItem('volverA'); } catch { /* sin vuelta */ }
    return /^\/(admin|horario-encargado|horas-mes|panel)\.html(\?[^#]*)?$/.test(v) ? v : '';
};
