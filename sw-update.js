/**
 * La app se pone al día sola.
 *
 * Una pantalla abierta (el móvil de alguien con la app en segundo plano, el iPad del bar, el panel
 * del dueño) sigue con el código con el que cargó hasta que se recarga. Antes se avisaba con una
 * barra que había que tocar, y casi nadie la tocaba (Coran, 9 dic 2026: «tener a la gente en la
 * última versión siempre»). Ahora:
 *  - Se comprueba si hay versión nueva al abrir, al volver a la app (desde segundo plano), al
 *    recuperar la red y cada 10 minutos con la pantalla encendida. La versión es la CACHE_NAME de
 *    sw.js, que se cambia en cada publicación con cambios de pantalla.
 *  - Si la hay, se recarga sola en cuanto es seguro: nadie tocando la pantalla en los últimos 30 s,
 *    ningún campo con el cursor, ninguna ventana abierta y nada escrito a medias. Lo normal es que
 *    pase justo al abrir la app, antes de que dé tiempo a tocar nada.
 *  - Si no es seguro, sale la barra de siempre («Toca para actualizar») y se vuelve a intentar
 *    cada 15 s. Nunca se pierde algo a medio escribir por recargar.
 *  - Sin red no se comprueba nada: sin conexión la app sigue funcionando (y fichando) como estaba.
 *
 * Pantallas sin nadie delante (el iPad mostrando el código) ponen `window.SW_ACTUALIZA_SOLO = true`
 * antes de cargar esto, y se recargan en cuanto haya versión nueva.
 */
(function () {
    'use strict';

    const QUIETO_MS = 30 * 1000;                 // sin tocar nada este rato, se puede recargar
    const ENTRE_RECARGAS_MS = 2 * 60 * 1000;     // nunca dos recargas automáticas seguidas
    const ENTRE_COMPROBACIONES_MS = 60 * 1000;
    const CADA_MS = 10 * 60 * 1000;
    const A_MEDIAS_MS = 30 * 60 * 1000;          // lo escrito hace más de esto ya no se protege

    /**
     * ¿Recargar ya, o enseñar la barra y esperar? Pura, para poder probarla (tests/actualizar-app.test.mjs).
     */
    function decidir({ soloActualizar, visible, quietoMs, editando, ventanaAbierta, aMedias, recargadaHaceMs }) {
        if (recargadaHaceMs !== null && recargadaHaceMs < ENTRE_RECARGAS_MS) return 'barra';
        if (soloActualizar) return 'recargar';
        if (aMedias) return 'barra';
        if (!visible) return 'recargar';
        if (editando || ventanaAbierta || quietoMs < QUIETO_MS) return 'barra';
        return 'recargar';
    }

    /** CACHE_NAME de un sw.js, o null. */
    function versionDe(texto) {
        const m = /CACHE_NAME\s*=\s*['"]([^'"]+)['"]/.exec(String(texto || ''));
        return m ? m[1] : null;
    }

    window.__actualizarApp = { decidir, versionDe };
    if (!('serviceWorker' in navigator) || typeof document === 'undefined') return;

    const soloActualizar = window.SW_ACTUALIZA_SOLO === true;
    let ultimaActividad = 0;
    let versionCargada = null;
    let ultimaComprobacion = 0;
    let pendiente = false;
    let reintento = null;
    const escritos = new Map();   // campo → cuándo se escribió en él por última vez

    const tocar = () => { ultimaActividad = Date.now(); };
    for (const ev of ['pointerdown', 'touchstart', 'keydown', 'wheel']) {
        document.addEventListener(ev, tocar, { capture: true, passive: true });
    }
    document.addEventListener('input', (e) => {
        tocar();
        if (e.target && 'value' in e.target) escritos.set(e.target, Date.now());
    }, true);

    function editando() {
        const a = document.activeElement;
        if (!a || a === document.body) return false;
        if (a.isContentEditable) return true;
        if (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') return true;
        if (a.tagName !== 'INPUT') return false;
        return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'hidden', 'image']
            .includes(String(a.type || '').toLowerCase());
    }

    const seVe = (el) => {
        if (!el.getClientRects().length) return false;
        const st = getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden';
    };

    function ventanaAbierta() {
        const candidatas = document.querySelectorAll(
            '[role="dialog"], [aria-modal="true"], dialog[open], .modal, .ent-modal, .sol-modal, .cam-modal');
        for (const el of candidatas) if (seVe(el)) return true;
        return false;
    }

    function aMedias() {
        const ahora = Date.now();
        for (const [el, cuando] of escritos) {
            if (!el.isConnected || ahora - cuando > A_MEDIAS_MS) { escritos.delete(el); continue; }
            if (String(el.value || '').trim() && seVe(el)) return true;
        }
        return false;
    }

    function recargadaHaceMs() {
        try {
            const t = Number(sessionStorage.getItem('appRecargadaEn') || 0);
            return t ? Date.now() - t : null;
        } catch { return null; }
    }

    function recargar() {
        try { sessionStorage.setItem('appRecargadaEn', String(Date.now())); } catch { /* nada */ }
        window.location.reload();
    }

    function mostrarBarra() {
        if (document.getElementById('swAvisoActualizar') || !document.body) return;
        const barra = document.createElement('button');
        barra.id = 'swAvisoActualizar';
        barra.type = 'button';
        barra.textContent = '↻ Hay una versión nueva. Toca para actualizar.';
        barra.style.cssText = [
            'position:fixed', 'left:0', 'right:0', 'bottom:0', 'z-index:99999',
            'background:#2563eb', 'color:#fff', 'border:none', 'padding:13px 16px',
            'text-align:center', 'font:600 14px -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif',
            'text-transform:none', 'letter-spacing:normal',
            'cursor:pointer', 'box-shadow:0 -2px 12px rgba(0,0,0,.25)',
        ].join(';');
        barra.addEventListener('click', recargar);
        document.body.appendChild(barra);
    }

    function intentar() {
        if (!pendiente) return;
        const que = decidir({
            soloActualizar,
            visible: document.visibilityState !== 'hidden',
            quietoMs: Date.now() - ultimaActividad,
            editando: editando(),
            ventanaAbierta: ventanaAbierta(),
            aMedias: aMedias(),
            recargadaHaceMs: recargadaHaceMs(),
        });
        if (que === 'recargar') { recargar(); return; }
        mostrarBarra();
        if (!reintento) reintento = setInterval(intentar, 15 * 1000);
    }

    function hayVersionNueva() {
        pendiente = true;
        intentar();
    }

    async function comprobar(forzar) {
        if (navigator.onLine === false) return;
        const ahora = Date.now();
        if (!forzar && ahora - ultimaComprobacion < ENTRE_COMPROBACIONES_MS) return;
        ultimaComprobacion = ahora;
        let v = null;
        try {
            const r = await fetch('/sw.js', { cache: 'no-store' });
            if (r.ok) v = versionDe(await r.text());
        } catch { /* sin red: ya se mirará */ }
        if (!v) return;
        if (versionCargada === null) { versionCargada = v; return; }
        if (v !== versionCargada) hayVersionNueva();
    }

    let registro = null;
    // updateViaCache:'none' evita que el navegador cachee sw.js hasta 24 h.
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => {
            registro = reg;
            reg.update().catch(() => {});
            // Un service worker nuevo instalado mientras esta pantalla seguía con el anterior.
            if (reg.waiting && navigator.serviceWorker.controller) hayVersionNueva();
            reg.addEventListener('updatefound', () => {
                const nuevo = reg.installing;
                if (!nuevo) return;
                nuevo.addEventListener('statechange', () => {
                    if (nuevo.state === 'installed' && navigator.serviceWorker.controller) hayVersionNueva();
                });
            });
        })
        .catch((err) => console.log('Error registrando SW:', err));

    comprobar(true);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            comprobar(false);
            if (registro) registro.update().catch(() => {});
        }
        intentar();
    });
    window.addEventListener('pageshow', (e) => { if (e.persisted) comprobar(true); });
    window.addEventListener('online', () => comprobar(true));
    setInterval(() => { if (document.visibilityState === 'visible') comprobar(false); }, CADA_MS);
})();
