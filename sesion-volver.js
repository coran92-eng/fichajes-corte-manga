/**
 * Sesión caducada en las pantallas de gerencia: al login y, al entrar, a la misma pantalla.
 * Se carga justo después de auth-cliente.js.
 *
 * Con sesión caducada las APIs contestan 401 o 403 según cuál, y la pantalla se quedaba en
 * «Error al leer registros». Y un 403 con la sesión buena (algo solo de gerencia) no debe echar a
 * nadie: ante cualquiera de los dos se pregunta al servidor si la sesión aún vale.
 */
(function () {
    const PAGINAS = /^\/(admin|horario-encargado|horas-mes|panel)\.html(\?[^#]*)?$/;
    const aqui = () => window.location.pathname + window.location.search;

    function guardarVuelta() {
        try { if (PAGINAS.test(aqui())) sessionStorage.setItem('volverA', aqui()); } catch { /* sin vuelta */ }
    }

    const destinoDeSiempre = window.destinoSinSesion;
    window.destinoSinSesion = (destino) => { guardarVuelta(); return destinoDeSiempre(destino); };

    const echarDeSiempre = window.siNoAutorizado;
    window.siNoAutorizado = (respuesta, destino) => (respuesta && respuesta.sesionValida ? false : echarDeSiempre(respuesta, destino));

    const pedir = window.fetch;
    const rechazo = (r) => r.status === 401 || r.status === 403;

    window.fetch = async function (recurso, opciones) {
        const respuesta = await pedir(recurso, opciones);
        const url = typeof recurso === 'string' ? recurso : recurso.url;
        if (!rechazo(respuesta) || !/(^|\/)api\//.test(url)) return respuesta;

        // Solo responde bien con sesión de encargado o gerencia. Si falla por otra cosa, no se echa a nadie.
        const prueba = await pedir('/api/horarios?modulo=ajustes-avisos', { cache: 'no-store' }).catch(() => null);
        if (!prueba || !rechazo(prueba)) { respuesta.sesionValida = true; return respuesta; }

        const deGerencia = !!sessionStorage.getItem('adminToken');
        const login = !deGerencia && window.location.pathname.endsWith('/horario-encargado.html')
            ? 'login-encargado.html' : 'login.html';
        window.siNoAutorizado({ status: 401 }, login);
        return new Promise(() => {});   // ya se está yendo: que no salga un error por el camino
    };
})();
