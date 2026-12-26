/**
 * Menú común de gerencia: la misma barra arriba en todas sus pantallas, para
 * no tener que volver atrás ni recordar qué botón llevaba a qué.
 * Se carga con <script src="/nav-gerencia.js" defer></script>.
 */
(function () {
    const SECCIONES = [
        ['Hoy', '/hoy.html'],
        // Lo que toca hacer con el equipo, con su plazo: solo gerencia.
        ...(sessionStorage.getItem('adminToken') ? [['Personal', '/personal.html']] : []),
        ['Horarios', '/horarios-gestion.html'],
        // La ficha de cada persona lleva contrato y horas: gerencia. El encargado, la gestión de siempre.
        ['Equipo', sessionStorage.getItem('adminToken') ? '/equipo.html' : '/admin.html?seccion=empleados'],
        ['Vacaciones', '/vacaciones.html'],
        ['Caja', '/caja-admin.html'],
        // Propinas: el encargado mete los importes y lo envía; gerencia lo valida.
        ['Propinas', '/propinas.html'],
        // Gerencia ve las horas para nóminas (con contrato); encargado, el previsto frente a lo real.
        ['Horas', sessionStorage.getItem('adminToken') ? '/nominas.html' : '/horas-mes.html'],
        ['Cómo va el bar', '/panel.html'],
        ['Registro y ajustes', '/admin.html'],
    ];
    const aqui = location.pathname.replace(/\/$/, '/index.html') + location.search;
    const activa = (url) => {
        if (url.includes('?')) return aqui.endsWith(url);
        if (url === '/admin.html') return location.pathname.endsWith('/admin.html') && !location.search.includes('seccion=');
        if (url === '/vacaciones.html') return /\/(vacaciones|calendario-anual)\.html/.test(location.pathname);
        if (url === '/horarios-gestion.html') return /horarios-gestion|horario-encargado/.test(location.pathname);
        if (url === '/equipo.html') return /equipo|persona\.html/.test(location.pathname) || location.search.includes('seccion=empleados');
        if (url === '/nominas.html' || url === '/horas-mes.html') return /nominas|horas-mes/.test(location.pathname);
        return location.pathname.endsWith(url);
    };

    const estilo = document.createElement('style');
    estilo.textContent = `
        .nav-gerencia { position: sticky; top: 0; z-index: 50; display: flex; gap: 6px; overflow-x: auto;
            padding: 8px 10px; margin: 0 auto 14px; max-width: 1100px; border-radius: 12px; background: #111827; scrollbar-width: none; }
        .nav-gerencia::-webkit-scrollbar { display: none; }
        .nav-gerencia a { flex: none; color: #d1d5db; text-decoration: none; font: 600 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            padding: 7px 12px; border-radius: 999px; white-space: nowrap; }
        .nav-gerencia a.activa { background: #fff; color: #111827; }
        .nav-gerencia a:not(.activa):hover { background: #1f2937; }
        .nav-gerencia a.salir { margin-left: auto; color: #fca5a5; }`;
    document.head.appendChild(estilo);

    const pintar = () => {
        if (document.querySelector('.nav-gerencia')) return;
        const nav = document.createElement('nav');
        nav.className = 'nav-gerencia';
        nav.setAttribute('aria-label', 'Gerencia');
        for (const [texto, url] of SECCIONES) {
            const a = document.createElement('a');
            a.href = url;
            a.textContent = texto;
            if (activa(url)) { a.className = 'activa'; a.setAttribute('aria-current', 'page'); }
            nav.appendChild(a);
        }
        // La sesión ya no se cierra al cerrar la app (api-cliente.js): para salir, aquí.
        const salir = document.createElement('a');
        salir.href = '/';
        salir.className = 'salir';
        salir.textContent = 'Salir';
        salir.addEventListener('click', (e) => {
            e.preventDefault();
            if (window.SesionGestion) window.SesionGestion.cerrar();
            window.location.href = '/';
        });
        nav.appendChild(salir);
        document.body.prepend(nav);
        nav.querySelector('.activa')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    };
    if (document.body) pintar(); else document.addEventListener('DOMContentLoaded', pintar);
})();
