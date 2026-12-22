// Firebase eliminado. Usamos fetch a Vercel API.
import { rangoPorDefecto, filtrar, cargarPaginas } from './registros.js';

let centrosDisponibles = [];

let callbackModal = null;
let fichajesGlobales = []; // Todo lo cargado del rango de fechas, sin filtrar
let registrosCortados = false;
let pestanaActiva = 'Cronológico';
let pintado = '';          // lo último que se pintó: si no cambia, no se toca la pantalla
let cargaRegistros = 0;    // para descartar la respuesta de un rango que ya no se mira
const TOPE_EN_PANTALLA = 10000;

document.addEventListener('DOMContentLoaded', () => {
    // Proteger ruta con token de sessionStorage
    if (!sessionStorage.getItem('adminToken')) {
        window.location.href = destinoSinSesion('login.html');
    } else {
        inicializarAdmin();
    }
});

async function inicializarAdmin() {
    // Los botones se enganchan antes de tocar la red: si una llamada tarda o
    // falla, la cabecera tiene que seguir respondiendo igualmente.
    configurarBotones();
    ponerRangoPorDefecto();
    configurarFiltros();
    configurarModal();

    await cargarCentros();
    inicializarEmpleados();
    cargarDatosEnTiempoReal();

    const btnConfig = document.getElementById('btnConfig');
    if(btnConfig) btnConfig.style.display = 'none';
}

async function cargarCentros() {
    try {
        const res = await fetch('/config.json');
        if (res.ok) {
            const cfg = await res.json();
            if (Array.isArray(cfg.centros)) centrosDisponibles = cfg.centros;
        }
    } catch {}

    const optionsHtml = centrosDisponibles.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');

    const filtroCentro = document.getElementById('filtroCentro');
    if (filtroCentro) {
        // Se vuelve a llamar al abrir «Empleados»: el filtro elegido no se pierde.
        const elegido = filtroCentro.value;
        filtroCentro.innerHTML = '<option value="">Todos los centros</option>' + optionsHtml;
        filtroCentro.value = elegido;
    }

    const selectCentroEmpleado = document.getElementById('selectCentroEmpleado');
    // El local es obligatorio al dar de alta: con «Sin asignar», su móvil usaba el último local que
    // tuviera guardado y sus fichajes iban allí (Paola R., 9 dic 2026).
    if (selectCentroEmpleado) selectCentroEmpleado.innerHTML = '<option value="" disabled selected>Elige su local…</option>' + optionsHtml;
}

let autoRefreshInterval = null;
let cargando = false;

/** GET /api/fichajes con estos parámetros. */
async function pedirFichajes(parametros) {
    const response = await fetch(`/api/fichajes?${new URLSearchParams(parametros)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Error de servidor');
    return response.json();
}

const filtrosElegidos = () => ({
    centro: document.getElementById('filtroCentro')?.value || '',
    empleado: document.getElementById('filtroEmpleado')?.value || '',
    desde: document.getElementById('filtroFechaDesde')?.value || '',
    hasta: document.getElementById('filtroFechaHasta')?.value || '',
});

function ponerRangoPorDefecto() {
    const { desde, hasta } = rangoPorDefecto();
    document.getElementById('filtroFechaDesde').value = desde;
    document.getElementById('filtroFechaHasta').value = hasta;
}

async function cargarRegistros({ aviso = false } = {}) {
    const serie = ++cargaRegistros;
    const { desde, hasta } = filtrosElegidos();
    cargando = true;
    if (aviso) mostrarMensaje('Cargando registros...', 'info');
    try {
        const { filas, cortado } = await cargarPaginas(pedirFichajes, { desde, hasta, tope: TOPE_EN_PANTALLA });
        if (serie !== cargaRegistros) return;
        fichajesGlobales = filas;
        registrosCortados = cortado;
        pintarRegistros();
        if (aviso) mostrarMensaje('✓ Registros sincronizados', 'success');
    } catch (error) {
        if (serie !== cargaRegistros) return;
        console.error("Error al obtener datos:", error);
        mostrarMensaje('✗ Error al leer registros', 'error');
    } finally {
        if (serie === cargaRegistros) cargando = false;
    }
}

function cargarDatosEnTiempoReal() {
    cargarRegistros({ aviso: true });

    // Actualizar cada 30 segundos, sin aviso: el cartel empujaba la página cada vez.
    if (autoRefreshInterval) clearInterval(autoRefreshInterval);
    autoRefreshInterval = setInterval(() => { if (!cargando) cargarRegistros(); }, 30000);
}

/** Pinta lo que dejan los filtros, sin mover al que está mirando (pestaña y posición). */
function pintarRegistros() {
    const filas = filtrar(fichajesGlobales, filtrosElegidos());
    const nota = document.getElementById('avisoRegistros');
    nota.textContent = registrosCortados
        ? `Hay demasiados registros: en pantalla solo están los ${fichajesGlobales.length} más recientes de esas fechas. Acorta el rango (el Excel sí los lleva todos).`
        : '';
    nota.hidden = !registrosCortados;

    const huella = JSON.stringify(filas);
    if (huella === pintado) return;
    pintado = huella;

    const tabs = document.getElementById('tabs');
    const contenido = document.getElementById('tabsContent');
    const posicion = { x: window.scrollX, y: window.scrollY, tabs: tabs.scrollLeft, tabla: contenido.scrollLeft };
    renderizarTablas(filas);
    tabs.scrollLeft = posicion.tabs;
    contenido.scrollLeft = posicion.tabla;
    window.scrollTo(posicion.x, posicion.y);
}

function renderizarTablas(fichajes) {
    if (fichajes.length === 0) {
        document.getElementById('stats').innerHTML = '';
        document.getElementById('tabs').innerHTML = '';
        document.getElementById('tabsContent').innerHTML =
            '<div class="empty"><p>No hay registros con estas fechas y filtros</p></div>';
        return;
    }

    // Agrupar por empleado
    const porEmpleado = {};
    fichajes.forEach(f => {
        if (!porEmpleado[f.empleado]) {
            porEmpleado[f.empleado] = [];
        }
        porEmpleado[f.empleado].push(f);
    });

    const empleados = Object.keys(porEmpleado).sort();

    mostrarEstadisticas(fichajes, empleados);
    crearPestanas(['Cronológico', ...empleados]);
    crearContenidoCronologico(fichajes);
    crearContenidoPestanas(porEmpleado, empleados);
    detectarDescansosLargos(porEmpleado);
    activarPestana(empleados.includes(pestanaActiva) ? pestanaActiva : 'Cronológico');
}

function activarPestana(nombre) {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.empleado === nombre));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.dataset.tab === nombre));
}

// ── Gestión de empleados ──────────────────────────────────────
function inicializarEmpleados() {
    renderEmpleados();
}

async function renderEmpleados(intento = 0) {
    const contenedor = document.getElementById('empleadosLista');
    if (!contenedor) return;
    contenedor.innerHTML = '<span style="color:#9ca3af;font-size:13px">Cargando...</span>';
    try {
        const response = await fetch('/api/empleados');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const raw = await response.json();
        const lista = raw.map(e => typeof e === 'string' ? { nombre: e, centro: '' } : e);

        if (lista.length === 0) {
            contenedor.innerHTML = '<span style="color:#9ca3af;font-size:13px">Sin empleados</span>';
            return;
        }
        const opcionesCentro = (sel) =>
            `<option value=""${!sel ? ' selected' : ''}>Sin centro</option>` +
            centrosDisponibles.map(c =>
                `<option value="${escHtml(c)}"${c === sel ? ' selected' : ''}>${escHtml(c)}</option>`
            ).join('');

        const ROLES = [
            { value: '',          label: 'Sin rol' },
            { value: 'sala',      label: 'Sala' },
            { value: 'cocina',    label: 'Cocina' },
            { value: 'barra',     label: 'Barra' },
            { value: 'limpieza',  label: 'Limpieza' },
            { value: 'encargado', label: 'Encargado' },
            { value: 'extra',     label: 'Extra' },
            { value: 'mixto',     label: 'Mixto (sala+cocina)' },
        ];
        const opcionesRol = (sel) => ROLES.map(r =>
            `<option value="${r.value}"${r.value === (sel || '') ? ' selected' : ''}>${r.label}</option>`
        ).join('');

        contenedor.innerHTML = lista.map(({ nombre, centro, rol, tiene_pin, tiene_telegram, horario_habitual }) => {
            const n = escHtml(nombre);
            // Dentro de onclick: cadena de JS y, por fuera, texto de atributo.
            const nJs = escHtml(JSON.stringify(nombre));
            return `
            <div class="empleado-tag empleado-rol--${escHtml(rol || 'sin')}">
                ${n}
                <select class="empleado-centro" data-nombre="${n}" title="Centro de ${n}">
                    ${opcionesCentro(centro)}
                </select>
                <select class="empleado-rol" data-nombre="${n}" title="Rol de ${n}">
                    ${opcionesRol(rol)}
                </select>
                <button type="button" class="btn-hab ${horario_habitual ? 'puesto' : ''}"
                        title="Horario habitual de ${n}"
                        onclick="window.abrirHorarioHabitual(${nJs})">
                    ${horario_habitual ? 'Horario ✓' : 'Horario'}
                </button>
                <button type="button" class="btn-pin ${tiene_pin ? 'con-pin' : 'sin-pin'}"
                        title="${tiene_pin ? `Generar un PIN nuevo a ${n}` : `Generar el PIN de ${n}`}"
                        onclick="window.gestionarPin(${nJs}, ${tiene_pin ? 'true' : 'false'})">
                    ${tiene_pin ? 'PIN ✓' : 'Generar PIN'}
                </button>${tiene_pin ? `
                <button type="button" class="btn-pin sin-pin" title="Quitarle el PIN a ${n}"
                        onclick="window.quitarPin(${nJs})">✕ PIN</button>` : ''}
                <span class="btn-pin ${tiene_telegram ? 'con-pin' : 'sin-pin'}"
                      title="${tiene_telegram ? `${n} ya está en el bot de Telegram` : `${n} todavía no ha escrito su PIN al bot de Telegram`}"
                      style="cursor:default">
                    ${tiene_telegram ? 'Telegram ✓' : 'Sin Telegram'}
                </span>
                <button type="button" title="Eliminar ${n}" onclick="window.confirmarEliminarEmpleado(${nJs})">✕</button>
            </div>`;
        }).join('');

        contenedor.querySelectorAll('.empleado-centro').forEach(sel => {
            sel.addEventListener('change', () =>
                window.asignarCentroEmpleado(sel.dataset.nombre, sel.value));
        });
        contenedor.querySelectorAll('.empleado-rol').forEach(sel => {
            sel.addEventListener('change', () =>
                window.asignarRolEmpleado(sel.dataset.nombre, sel.value));
        });
    } catch (err) {
        if (intento < 2) {
            await new Promise(r => setTimeout(r, 1500));
            return renderEmpleados(intento + 1);
        }
        contenedor.innerHTML = '<span style="color:#ef4444;font-size:13px">Error al cargar empleados — <button onclick="window.renderEmpleados()" style="background:none;border:none;color:#2563eb;cursor:pointer;text-decoration:underline;font-size:13px;padding:0">Reintentar</button></span>';
    }
}
window.renderEmpleados = renderEmpleados;

// ── Red del local ─────────────────────────────────────────────
// Se autoriza pulsando el botón DESDE DENTRO del bar: así no hay que saber
// ninguna dirección técnica, y el día que el operador la cambie se repite.
window.abrirRedLocal = function() {
    const sel = document.getElementById('redCentro');
    sel.innerHTML = centrosDisponibles.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
    document.getElementById('modalRed').style.display = 'flex';
    window.cargarEstadoRed();
};

const tokenAdmin = () => sessionStorage.getItem('adminToken') || '';

/** Identificador de este aparato, el mismo que usa la pantalla de fichaje. */
function idDispositivoAdmin() {
    try {
        let id = localStorage.getItem('device_id');
        if (!id) {
            id = 'dev_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
            localStorage.setItem('device_id', id);
        }
        return id;
    } catch { return ''; }
}

window.cargarEstadoRed = async function() {
    const centro = document.getElementById('redCentro').value;
    const estado = document.getElementById('redEstado');
    const lista = document.getElementById('redLista');
    estado.textContent = 'Comprobando...';
    lista.innerHTML = '';

    try {
        const res = await fetch(`/api/red-local?centro=${encodeURIComponent(centro)}`, {
            cache: 'no-store', headers: { 'X-Device-Id': idDispositivoAdmin() },
        });
        const d = await res.json();

        // Que la pantalla de fichaje de ESTE aparato sepa si es el iPad del bar:
        // así no pide código ni recuerda a ningún dueño.
        try { localStorage.setItem('dispositivoDeConfianza', d.es_de_confianza ? '1' : '0'); } catch {}

        // Sin sesión de gerencia válida el servidor no manda ni redes ni aparatos.
        if (!Array.isArray(d.autorizadas)) {
            estado.textContent = 'Tu sesión de gerencia ha caducado. Vuelve a entrar.';
            return;
        }

        if (d.sin_configurar) {
            estado.innerHTML = `<span style="color:#b45309">⚠ Sin configurar: ahora mismo se puede fichar desde cualquier sitio.</span>`;
        } else if (d.estas_dentro) {
            estado.innerHTML = `<span style="color:#059669">✓ Estás en una red autorizada.</span>`;
        } else {
            estado.innerHTML = `<span style="color:#b91c1c">✗ Esta red NO está autorizada: desde aquí no se puede fichar.</span>`;
        }
        estado.innerHTML += `<div style="color:#6b7280;font-size:12px;margin-top:4px">Tu conexión ahora: <code>${escHtml(d.red_actual || '—')}</code></div>`;

        lista.innerHTML = d.autorizadas.length
            ? '<div style="font-size:12px;font-weight:700;color:#6b7280;margin-bottom:5px">REDES AUTORIZADAS</div>' +
              d.autorizadas.map(r => `
                <div style="display:flex;align-items:center;gap:8px;font-size:13px;padding:6px 0;border-bottom:1px solid #e5e7eb">
                    <code style="flex:1">${escHtml(r)}</code>
                    <button type="button" onclick="window.quitarRed(${escHtml(JSON.stringify(r))})"
                            style="border:1px solid #fca5a5;background:none;color:#b91c1c;border-radius:6px;padding:3px 8px;font-size:11px;cursor:pointer;font-weight:600">Quitar</button>
                </div>`).join('')
            : '<div style="font-size:13px;color:#9ca3af">Ninguna red autorizada todavía.</div>';

        // Marcado antes del 22 dic 2026 en un local sin wifi autorizada: no se puede pasar solo a testigo.
        const volverAMarcar = (d.dispositivos_info || []).some((a) => a.este && a.volver_a_marcar);

        // ── El código del bar y este aparato ──
        const qrTxt = !d.qr_configurado
            ? '<span style="color:#b45309">⚠ El código del bar no está activado (falta <code>QR_SECRET</code> en el servidor). De momento se ficha sin él.</span>'
            : !d.qr_en_uso
                ? '<span style="color:#b45309">⚠ Falta marcar el iPad del bar. Hasta entonces se ficha sin código: nadie lo está mostrando. Márcalo desde el propio iPad, estando dentro del local.</span>'
                : d.es_de_confianza
                    ? '<span style="color:#059669">✓ Este aparato es el del local: ficha sin leer ningún código.</span>'
                    : '<span style="color:#6b7280">Este aparato tendrá que leer el código del bar para fichar.</span>';

        lista.innerHTML += `
            <div style="margin-top:16px;padding-top:14px;border-top:1px solid #e5e7eb">
                <div style="font-size:12px;font-weight:700;color:#6b7280;margin-bottom:5px">CÓDIGO DEL BAR</div>
                <div style="font-size:13px;line-height:1.5;margin-bottom:10px">${qrTxt}</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                    ${d.es_de_confianza && !volverAMarcar
                        ? `<button type="button" onclick="window.quitarConfianza()" style="border:1px solid #fca5a5;background:none;color:#b91c1c;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer;font-weight:600">Quitar la confianza a este aparato</button>`
                        : `<button type="button" onclick="window.marcarConfianza()" style="border:none;background:#10b981;color:white;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer;font-weight:600">Este es el iPad del local</button>`}
                    ${d.qr_configurado
                        ? `<button type="button" onclick="window.abrirPantallaQr()" style="border:none;background:#2563eb;color:white;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer;font-weight:600">Mostrar el código a pantalla completa</button>`
                        : ''}
                </div>
                ${(d.dispositivos_info || []).length
                    ? `<div style="font-size:12px;font-weight:700;color:#6b7280;margin:14px 0 5px">APARATOS DE CONFIANZA DE ESTE LOCAL</div>` +
                      d.dispositivos_info.map((a) => {
                          const id = String(a.id).replace(/[^\w-]/g, '');
                          const cuando = a.marcado_en ? new Date(Number(a.marcado_en)).toLocaleString('es-ES', {
                              timeZone: 'Europe/Madrid', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
                          return `<div style="display:flex;align-items:center;gap:8px;font-size:13px;padding:6px 0;border-bottom:1px solid #e5e7eb">
                              <span style="flex:1">${a.este ? '<b>Este aparato</b>' : 'Otro aparato'}
                                  <span style="color:#9ca3af">· …${id.slice(-4)}${cuando ? ` · marcado el ${cuando}` : ''}</span>${a.volver_a_marcar ? ' <span style="color:#b45309;font-weight:600">· Vuelve a marcarlo</span>' : ''}</span>
                              <button type="button" onclick="window.quitarAparato('${id}', ${a.este ? 'true' : 'false'})"
                                  style="border:1px solid #fca5a5;background:none;color:#b91c1c;border-radius:6px;padding:3px 8px;font-size:11px;cursor:pointer;font-weight:600">Quitar</button>
                          </div>`;
                      }).join('') +
                      `<div style="font-size:12px;color:#9ca3af;margin-top:6px">¿Uno marcado por error? Quítalo aquí, desde cualquier aparato. En ese iPad, borra después los datos de la app para que vuelva a ser normal.</div>`
                    : ''}
            </div>`;

        // ── Bloquear Telegram (antes «solo tablet»; ya no toca la app: se ficha siempre desde el móvil con el código) ──
        const soloTxt = d.fichaje_solo_confianza
            ? '<span style="color:#b91c1c">Activado: no se puede fichar por Telegram. En la app se ficha siempre desde el móvil, con el código de la tablet.</span>'
            : '<span style="color:#6b7280">Desactivado: además de la app, se puede fichar por Telegram compartiendo ubicación (si está configurada abajo).</span>';
        lista.innerHTML += `
            <div style="margin-top:16px;padding-top:14px;border-top:1px solid #e5e7eb">
                <div style="font-size:12px;font-weight:700;color:#6b7280;margin-bottom:5px">BLOQUEAR FICHAJE POR TELEGRAM</div>
                <div style="font-size:13px;line-height:1.5;margin-bottom:10px">${soloTxt}</div>
                ${d.fichaje_solo_confianza
                    ? `<button type="button" onclick="window.quitarSoloTablet()" style="border:1px solid #fca5a5;background:none;color:#b91c1c;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer;font-weight:600">Volver a permitir Telegram</button>`
                    : `<button type="button" onclick="window.activarSoloTablet()" style="border:none;background:#b91c1c;color:white;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer;font-weight:600">Bloquear Telegram</button>`}
                <div style="font-size:12px;color:#9ca3af;margin-top:6px">En la app nadie ficha por nadie: cada uno desde su móvil, con su PIN y el código de la tablet. Esto solo apaga además el fichaje por Telegram con ubicación.</div>
            </div>`;

        // ── Ubicación del local: fichar por ubicación (app fuera de la wifi, y Telegram) ──
        const ubiTxt = d.ubicacion_configurada
            ? `<span style="color:#059669">✓ Activado. Radio: ${escHtml(d.radio_fichaje_m)} m.</span>`
                + (d.autorizadas?.length ? ' Fuera de la wifi del local, en la app se puede fichar estando dentro de ese radio.' : '')
            : '<span style="color:#6b7280">Desactivado: sin ubicación del local, fuera de su wifi no se puede fichar (ni por Telegram).</span>';
        lista.innerHTML += `
            <div style="margin-top:16px;padding-top:14px;border-top:1px solid #e5e7eb">
                <div style="font-size:12px;font-weight:700;color:#6b7280;margin-bottom:5px">UBICACIÓN DEL LOCAL (FICHAR POR UBICACIÓN)</div>
                <div style="font-size:13px;line-height:1.5;margin-bottom:10px">${ubiTxt}</div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                    <label style="font-size:12px;color:#6b7280">Radio (m)
                        <input type="number" id="radioFichajeTelegram" min="20" max="1000" value="${escHtml(d.radio_fichaje_m)}"
                               style="width:70px;padding:4px 6px;border:1px solid #d1d5db;border-radius:6px;font-size:12px">
                    </label>
                    <button type="button" onclick="window.marcarUbicacionCentro()"
                            style="border:none;background:#7c3aed;color:white;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer;font-weight:600">
                        Usar mi ubicación actual como la del local
                    </button>
                    ${d.ubicacion_configurada
                        ? `<button type="button" onclick="window.quitarUbicacionCentro()" style="border:1px solid #fca5a5;background:none;color:#b91c1c;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer;font-weight:600">Desactivar</button>`
                        : ''}
                </div>
                <div style="font-size:12px;color:#9ca3af;margin-top:6px">Hazlo estando dentro del local: la ubicación que compartas ahora es la que se usará para comparar la de cada fichaje por ubicación (en la app, fuera de la wifi; y por Telegram). Radio recomendado: 50 m. Menos de 30 m da fallos dentro del local; más de 100 m deja fichar desde la calle de al lado.</div>
            </div>`;
    } catch {
        estado.textContent = 'No se pudo comprobar la red';
    }
};

window.activarSoloTablet = async function() {
    const centro = document.getElementById('redCentro').value;
    if (!confirm(
        `¿Bloquear el fichaje por Telegram en "${centro}"?\n\n` +
        `En la app se sigue fichando desde el móvil de cada uno, con su PIN y el código de la tablet.`
    )) return;
    try {
        const res = await fetch(`/api/red-local?recurso=modo-fichaje&centro=${encodeURIComponent(centro)}`, {
            method: 'POST', headers: { 'X-Auth-Token': tokenAdmin() },
        });
        if (siNoAutorizado(res, 'login.html')) return;
        const d = await res.json().catch(() => ({}));
        if (!res.ok) { mostrarMensaje(`✗ ${d.error || 'No se ha podido activar'}`, 'error'); return; }
        mostrarMensaje('✓ Fichaje por Telegram bloqueado', 'success');
        window.cargarEstadoRed();
    } catch {
        mostrarMensaje('✗ Error de conexión', 'error');
    }
};

window.quitarSoloTablet = async function() {
    const centro = document.getElementById('redCentro').value;
    if (!confirm('¿Permitir de nuevo fichar por Telegram con ubicación? La ubicación del móvil se puede falsear.')) return;
    try {
        const res = await fetch(`/api/red-local?recurso=modo-fichaje&centro=${encodeURIComponent(centro)}`, {
            method: 'DELETE', headers: { 'X-Auth-Token': tokenAdmin() },
        });
        if (siNoAutorizado(res, 'login.html')) return;
        mostrarMensaje('Fichaje por Telegram permitido de nuevo', 'success');
        window.cargarEstadoRed();
    } catch {
        mostrarMensaje('✗ Error de conexión', 'error');
    }
};

window.marcarUbicacionCentro = function() {
    const centro = document.getElementById('redCentro').value;
    if (!navigator.geolocation) { mostrarMensaje('✗ Este navegador no puede obtener la ubicación', 'error'); return; }
    const radio = Number(document.getElementById('radioFichajeTelegram')?.value || 150);
    mostrarMensaje('Obteniendo tu ubicación...', 'info');
    navigator.geolocation.getCurrentPosition(async (pos) => {
        try {
            const res = await fetch(`/api/red-local?recurso=ubicacion&centro=${encodeURIComponent(centro)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
                body: JSON.stringify({ lat: pos.coords.latitude, lng: pos.coords.longitude, radio_m: radio }),
            });
            if (siNoAutorizado(res, 'login.html')) return;
            const d = await res.json().catch(() => ({}));
            if (!res.ok) { mostrarMensaje(`✗ ${d.error || 'No se ha podido guardar'}`, 'error'); return; }
            mostrarMensaje('✓ Ubicación del local guardada', 'success');
            window.cargarEstadoRed();
        } catch {
            mostrarMensaje('✗ Error de conexión', 'error');
        }
    }, () => {
        mostrarMensaje('✗ No se ha podido obtener tu ubicación. Revisa los permisos del navegador.', 'error');
    }, { enableHighAccuracy: true, timeout: 10000 });
};

window.quitarUbicacionCentro = async function() {
    const centro = document.getElementById('redCentro').value;
    if (!confirm('¿Desactivar el fichaje por Telegram para este centro?')) return;
    try {
        const res = await fetch(`/api/red-local?recurso=ubicacion&centro=${encodeURIComponent(centro)}`, {
            method: 'DELETE', headers: { 'X-Auth-Token': tokenAdmin() },
        });
        if (siNoAutorizado(res, 'login.html')) return;
        mostrarMensaje('Fichaje por Telegram desactivado', 'success');
        window.cargarEstadoRed();
    } catch {
        mostrarMensaje('✗ Error de conexión', 'error');
    }
};

window.marcarConfianza = async function() {
    const centro = document.getElementById('redCentro').value;
    if (!confirm(
        `¿Marcar ESTE aparato como el del local para "${centro}"?\n\n` +
        `Desde él se podrá fichar sin leer el código. Hazlo solo con el iPad del bar, y estando dentro.`
    )) return;
    try {
        const res = await fetch(`/api/red-local?recurso=dispositivo&centro=${encodeURIComponent(centro)}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Auth-Token': tokenAdmin(),
                'X-Device-Id': idDispositivoAdmin(),
            },
            body: JSON.stringify({ centro, device_id: idDispositivoAdmin() }),
        });
        if (siNoAutorizado(res, 'login.html')) return;
        const d = await res.json();
        if (!res.ok) throw new Error(d.error || '');
        mostrarMensaje(d.ya_estaba ? 'Ya estaba marcado' : '✓ Aparato marcado como el del local', 'success');
        window.cargarEstadoRed();
    } catch (e) {
        mostrarMensaje(`✗ ${e.message || 'No se ha podido marcar'}`, 'error');
    }
};

window.quitarConfianza = async function() {
    const centro = document.getElementById('redCentro').value;
    if (!confirm('¿Quitar la confianza a este aparato? Pasará a necesitar el código del bar para fichar.')) return;
    try {
        const res = await fetch(`/api/red-local?recurso=dispositivo&centro=${encodeURIComponent(centro)}&id=${encodeURIComponent(idDispositivoAdmin())}`, {
            method: 'DELETE',
            headers: {
                'X-Auth-Token': tokenAdmin(),
                'X-Device-Id': idDispositivoAdmin(),
            },
        });
        if (siNoAutorizado(res, 'login.html')) return;
        mostrarMensaje('Confianza retirada', 'success');
        window.cargarEstadoRed();
    } catch {
        mostrarMensaje('✗ Error al quitar la confianza', 'error');
    }
};

// Quitar un aparato de confianza desde otro (un iPad marcado por error en el local que no era).
window.quitarAparato = async function(id, esEste) {
    const centro = document.getElementById('redCentro').value;
    if (!confirm(esEste
        ? '¿Quitar la confianza a este aparato? Pasará a necesitar el código del bar para fichar.'
        : `¿Quitar ese aparato de los de confianza de ${centro}? Si es un iPad, dejará de valer como pantalla del código de este local.`)) return;
    try {
        const res = await fetch(`/api/red-local?recurso=dispositivo&centro=${encodeURIComponent(centro)}&id=${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { 'X-Auth-Token': tokenAdmin(), 'X-Device-Id': idDispositivoAdmin() },
        });
        if (siNoAutorizado(res, 'login.html')) return;
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '');
        mostrarMensaje('Aparato quitado', 'success');
        window.cargarEstadoRed();
    } catch (e) {
        mostrarMensaje(`✗ ${e.message || 'No se ha podido quitar'}`, 'error');
    }
};

window.abrirPantallaQr = function() {
    const centro = document.getElementById('redCentro').value;
    window.open(`qr.html?centro=${encodeURIComponent(centro)}`, '_blank');
};

window.autorizarRed = async function() {
    const centro = document.getElementById('redCentro').value;
    if (!confirm(`¿Autorizar la red desde la que estás ahora para fichar en "${centro}"?\n\nHazlo solo si estás dentro del local.`)) return;
    try {
        const res = await fetch('/api/red-local', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Auth-Token': tokenAdmin(),
                'X-Device-Id': idDispositivoAdmin(),
            },
            body: JSON.stringify({ centro }),
        });
        if (siNoAutorizado(res, 'login.html')) return;
        const d = await res.json();
        if (!res.ok) throw new Error(d.error || '');
        mostrarMensaje(d.ya_estaba ? 'Esta red ya estaba autorizada' : '✓ Red autorizada', 'success');
        window.cargarEstadoRed();
    } catch (e) {
        mostrarMensaje(`✗ ${e.message || 'Error al autorizar la red'}`, 'error');
    }
};

window.quitarRed = async function(red) {
    const centro = document.getElementById('redCentro').value;
    if (!confirm(`¿Quitar la red ${red}? Desde ella ya no se podrá fichar.`)) return;
    try {
        const res = await fetch(`/api/red-local?centro=${encodeURIComponent(centro)}&red=${encodeURIComponent(red)}`, {
            method: 'DELETE',
            headers: { 'X-Auth-Token': tokenAdmin() },
        });
        if (siNoAutorizado(res, 'login.html')) return;
        mostrarMensaje('Red retirada', 'success');
        window.cargarEstadoRed();
    } catch {
        mostrarMensaje('✗ Error al quitar la red', 'error');
    }
};

// ── Horario habitual por empleado ─────────────────────────────
// Se configura una vez y evita depender de que se suba el horario semanal.
const DIAS_SEMANA = [
    { n: 1, label: 'Lunes' }, { n: 2, label: 'Martes' }, { n: 3, label: 'Miércoles' },
    { n: 4, label: 'Jueves' }, { n: 5, label: 'Viernes' }, { n: 6, label: 'Sábado' },
    { n: 7, label: 'Domingo' },
];
let habEmpleadoActual = '';

window.abrirHorarioHabitual = async function(nombre) {
    habEmpleadoActual = nombre;
    document.getElementById('habTitulo').textContent = `Horario habitual · ${nombre}`;

    let actual = {};
    try {
        const res = await fetch('/api/empleados');
        const lista = await res.json();
        const emp = lista.find(e => e.nombre === nombre);
        if (emp && emp.horario_habitual) actual = JSON.parse(emp.horario_habitual);
    } catch {}

    document.getElementById('habDias').innerHTML = DIAS_SEMANA.map(d => `
        <div class="hab-fila">
            <span>${d.label}</span>
            <input type="time" step="300" id="hab-${d.n}" value="${escHtml(actual[d.n] || '')}">
            <button type="button" onclick="document.getElementById('hab-${d.n}').value=''">Libra</button>
        </div>`).join('');

    document.getElementById('modalHabitual').classList.add('visible');
};

window.cerrarHorarioHabitual = function() {
    document.getElementById('modalHabitual').classList.remove('visible');
};

window.guardarHorarioHabitual = async function() {
    const horario = {};
    DIAS_SEMANA.forEach(d => {
        const v = document.getElementById(`hab-${d.n}`)?.value;
        if (v) horario[d.n] = v;
    });

    try {
        const res = await fetch('/api/empleados', {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'X-Auth-Token': tokenAdmin(),
            },
            body: JSON.stringify({
                nombre: habEmpleadoActual,
                horario_habitual: Object.keys(horario).length ? JSON.stringify(horario) : '',
            }),
        });
        if (siNoAutorizado(res, 'login.html')) return;
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '');
        mostrarMensaje(`✓ Horario habitual guardado para "${habEmpleadoActual}"`, 'success');
        window.cerrarHorarioHabitual();
        renderEmpleados();
    } catch (e) {
        mostrarMensaje(`✗ ${e.message || 'Error al guardar el horario'}`, 'error');
    }
};

window.confirmarEliminarEmpleado = function(nombre) {
    mostrarModal(
        '👤 Eliminar empleado',
        `¿Eliminar a "${nombre}" de la lista? Sus fichajes anteriores se conservarán.`,
        async () => {
            try {
                const response = await fetch('/api/empleados', {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
                    body: JSON.stringify({ nombre })
                });
                if (siNoAutorizado(response, 'login.html')) return;
                if (!response.ok) throw new Error();
                renderEmpleados();
                mostrarMensaje(`✓ "${nombre}" eliminado`, 'success');
            } catch {
                mostrarMensaje(`✗ Error al eliminar "${nombre}"`, 'error');
            }
        }
    );
};

window.asignarCentroEmpleado = async function(nombre, centro) {
    try {
        const response = await fetch('/api/empleados', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
            body: JSON.stringify({ nombre, centro })
        });
        if (siNoAutorizado(response, 'login.html')) return;
        if (!response.ok) throw new Error();
        mostrarMensaje(`✓ "${nombre}" asignado a ${centro || 'sin centro'}`, 'success');
    } catch {
        mostrarMensaje(`✗ Error al asignar centro a "${nombre}"`, 'error');
        renderEmpleados();
    }
};

/**
 * PIN del empleado: es con lo que entra en su móvil.
 *
 * Lo genera el servidor y se enseña UNA sola vez. Como se guarda hasheado, no
 * hay forma de recuperarlo después: solo de generar otro. Y generar otro cierra
 * las sesiones que tuviera abiertas, que es la vía para un móvil perdido.
 */
window.gestionarPin = async function(nombre, tienePin) {
    const accion = tienePin
        ? confirm(
            `"${nombre}" ya tiene PIN.\n\n` +
            `Aceptar = generar uno nuevo (el anterior deja de valer y se cierran sus sesiones)\n` +
            `Cancelar = no tocar nada`)
        : confirm(`Generar el PIN de "${nombre}" para que pueda entrar en su móvil?`);
    if (!accion) return;

    try {
        const response = await fetch('/api/empleados', {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'X-Auth-Token': tokenAdmin(),
            },
            body: JSON.stringify({ nombre, pin: 'generar' })
        });
        if (siNoAutorizado(response, 'login.html')) return;
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || '');
        mostrarPinNuevo(nombre, data.pin);
        renderEmpleados();
    } catch (e) {
        mostrarMensaje(`✗ ${e.message || 'Error al generar el PIN'}`, 'error');
    }
};

// ── Mi PIN de gerencia ────────────────────────────────────────
// El mismo teclado con el que entra el equipo sirve para entrar al panel:
// el número decide el destino.
window.gestionarPinAdmin = async function() {
    let configurado = false;
    try {
        const r = await fetch('/api/empleados?recurso=pin-admin', { headers: { 'X-Auth-Token': tokenAdmin() } });
        if (siNoAutorizado(r, 'login.html')) return;
        configurado = (await r.json()).configurado;
    } catch {}

    const seguir = confirm(configurado
        ? 'Ya tienes PIN de acceso.\n\nAceptar = generar uno nuevo (el anterior deja de valer)\nCancelar = no tocar nada'
        : 'Se generará tu PIN para entrar al panel desde el móvil, sin escribir usuario ni contraseña.\n\n¿Seguimos?');
    if (!seguir) return;

    try {
        const r = await fetch('/api/empleados?recurso=pin-admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
        });
        if (siNoAutorizado(r, 'login.html')) return;
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || '');
        mostrarPinNuevo('Gerencia', d.pin);
    } catch (e) {
        mostrarMensaje(`✗ ${e.message || 'Error al generar el PIN'}`, 'error');
    }
};

window.quitarPin = async function(nombre) {
    if (!confirm(`¿Quitarle el PIN a "${nombre}"? No podrá entrar en su móvil hasta que se le genere otro.`)) return;
    try {
        const r = await fetch('/api/empleados', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
            body: JSON.stringify({ nombre, pin: '' })
        });
        if (siNoAutorizado(r, 'login.html')) return;
        if (!r.ok) throw new Error();
        mostrarMensaje(`✓ PIN retirado a "${nombre}"`, 'success');
        renderEmpleados();
    } catch {
        mostrarMensaje('✗ Error al quitar el PIN', 'error');
    }
};

/** Enseña el PIN recién generado. Es la única vez que se puede ver. */
function mostrarPinNuevo(nombre, pin) {
    const fondo = document.createElement('div');
    fondo.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:200;'
        + 'display:flex;align-items:center;justify-content:center;padding:20px';
    fondo.innerHTML = `
        <div style="background:white;border-radius:14px;padding:26px;max-width:380px;width:100%;text-align:center;color:#1f2937">
            <div style="font-size:15px;color:#6b7280;margin-bottom:4px">PIN de</div>
            <div style="font-size:19px;font-weight:800;margin-bottom:18px">${escHtml(nombre)}</div>
            <div id="pinNuevoVal" style="font-family:ui-monospace,monospace;font-size:40px;font-weight:800;
                 letter-spacing:6px;background:#f3f4f6;border-radius:12px;padding:16px;margin-bottom:16px">${escHtml(pin)}</div>
            <div style="background:#fef3c7;color:#92400e;border-radius:9px;padding:12px;font-size:13px;
                 line-height:1.5;margin-bottom:18px;text-align:left">
                <strong>Apúntalo ahora.</strong> No se puede volver a ver: si se pierde, hay que generar otro.
            </div>
            <div style="display:flex;gap:8px">
                <button id="pinCopiar" style="flex:1;background:#f3f4f6;color:#374151;border:none;
                        border-radius:9px;padding:13px;font-weight:700;cursor:pointer">Copiar</button>
                <button id="pinCerrar" style="flex:1;background:#10b981;color:white;border:none;
                        border-radius:9px;padding:13px;font-weight:700;cursor:pointer">Ya lo tengo</button>
            </div>
        </div>`;
    document.body.appendChild(fondo);

    fondo.querySelector('#pinCopiar').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(pin);
            fondo.querySelector('#pinCopiar').textContent = '✓ Copiado';
        } catch {
            // Sin permiso de portapapeles se selecciona para copiar a mano.
            const r = document.createRange();
            r.selectNodeContents(fondo.querySelector('#pinNuevoVal'));
            const sel = window.getSelection();
            sel.removeAllRanges(); sel.addRange(r);
        }
    });
    fondo.querySelector('#pinCerrar').addEventListener('click', () => fondo.remove());
}

window.asignarRolEmpleado = async function(nombre, rol) {
    try {
        const response = await fetch('/api/empleados', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
            body: JSON.stringify({ nombre, rol })
        });
        if (siNoAutorizado(response, 'login.html')) return;
        if (!response.ok) throw new Error();
        const etiqueta = rol ? rol.charAt(0).toUpperCase() + rol.slice(1) : 'sin rol';
        mostrarMensaje(`✓ "${nombre}" · rol: ${etiqueta}`, 'success');
        renderEmpleados();
    } catch {
        mostrarMensaje(`✗ Error al asignar rol a "${nombre}"`, 'error');
        renderEmpleados();
    }
};

function configurarFormEmpleados() {
    document.getElementById('formNuevoEmpleado').addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = document.getElementById('inputNuevoEmpleado');
        const nombre = input.value.trim();
        const centro = document.getElementById('selectCentroEmpleado')?.value || '';
        if (!nombre) return;
        if (!centro) { mostrarMensaje('✗ Elige el local de la persona', 'error'); return; }

        try {
            const response = await fetch('/api/empleados', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
                body: JSON.stringify({ nombre, centro })
            });
            if (siNoAutorizado(response, 'login.html')) return;
            if (!response.ok) {
                const data = await response.json();
                mostrarMensaje(`⚠ ${data.error || 'Error al añadir'}`, 'error');
                return;
            }
            input.value = '';
            renderEmpleados();
            mostrarMensaje(`✓ "${nombre}" añadido${centro ? ` a ${centro}` : ''}`, 'success');
        } catch {
            mostrarMensaje('✗ Error de conexión', 'error');
        }
    });
}

/** Texto plano dentro del HTML: los motivos los escribe el equipo. */
function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
}

function crearContenidoCronologico(fichajes) {
    const filas = fichajes
        .map(f => `
            <tr>
                <td class="fecha">${escHtml(f.fecha)}</td>
                <td class="hora">${escHtml(f.hora)}</td>
                <td><strong>${escHtml(f.empleado)}</strong></td>
                <td>
                    <span class="tipo ${escHtml(f.tipo)}">
                        ${escHtml(getTipoLabel(f.tipo))}
                    </span>
                    ${f.hora_prevista ? `<div style="font-size:11px;color:#9ca3af;margin-top:3px">previsto ${escHtml(String(f.hora_prevista).slice(0, 5))}</div>` : ''}
                    ${f.motivo ? `<div style="font-size:12px;color:#b45309;margin-top:3px">${escHtml(f.motivo)}</div>` : ''}
                </td>
                ${f.centro ? `<td style="font-size:12px;color:#6b7280">${escHtml(f.centro)}</td>` : '<td></td>'}
            </tr>
        `)
        .join('');

    const html = `
        <div class="tab-content" data-tab="Cronológico">
            <table>
                <thead>
                    <tr>
                        <th>Fecha</th>
                        <th>Hora</th>
                        <th>Empleado</th>
                        <th>Tipo</th>
                    </tr>
                </thead>
                <tbody>
                    ${filas}
                </tbody>
            </table>
        </div>
    `;

    document.getElementById('tabsContent').innerHTML = html;
}

function detectarDescansosLargos(porEmpleado) {
    const avisoHTML = document.createElement('div');
    avisoHTML.className = 'aviso-descanso';
    let tieneAvisos = false;

    let contenidoAvisos = '<div class="aviso-titulo">⚠️ Descansos que exceden 20 minutos:</div>';

    Object.keys(porEmpleado).forEach(empleado => {
        // Orden cronológico normal (del más antiguo al más nuevo) para calcular
        const fichajes = [...porEmpleado[empleado]]
            .sort((a, b) => new Date(a.fecha + ' ' + a.hora) - new Date(b.fecha + ' ' + b.hora));

        for (let i = 0; i < fichajes.length - 1; i++) {
            const actual = fichajes[i];
            if (actual.tipo === 'inicio_descanso') {
                const siguiente = fichajes[i + 1];
                if (siguiente && siguiente.tipo === 'fin_descanso') {
                    const inicio = new Date(actual.fecha + ' ' + actual.hora);
                    const fin = new Date(siguiente.fecha + ' ' + siguiente.hora);
                    const duracion = (fin - inicio) / (1000 * 60); // en minutos

                    if (duracion > 20) {
                        tieneAvisos = true;
                        const minutos = Math.round(duracion);
                        contenidoAvisos += `
                            <div class="aviso-detalle">
                                <strong>${escHtml(empleado)}</strong>:
                                ${escHtml(actual.hora)} - ${escHtml(siguiente.hora)}
                                (<span class="duracion-descanso">${minutos} min</span>)
                            </div>
                        `;
                    }
                }
            }
        }
    });

    if (tieneAvisos) {
        avisoHTML.innerHTML = contenidoAvisos;
        avisoHTML.classList.add('visible');
        const containerInicio = document.querySelector('[data-tab="Cronológico"]');
        if (containerInicio) {
            containerInicio.insertAdjacentElement('beforebegin', avisoHTML);
        }
    }
}

function mostrarEstadisticas(fichajes, empleados) {
    const statsHtml = `
        <div class="stat-card">
            <div class="stat-value">${fichajes.length}</div>
            <div class="stat-label">Total Registros</div>
        </div>
        <div class="stat-card">
            <div class="stat-value">${empleados.length}</div>
            <div class="stat-label">Empleados con actividad</div>
        </div>
        <div class="stat-card">
            <div class="stat-value">${new Date().toLocaleDateString('es-ES')}</div>
            <div class="stat-label">Fecha de Hoy</div>
        </div>
    `;
    document.getElementById('stats').innerHTML = statsHtml;
}

function crearPestanas(empleadosConCronologico) {
    const tabsHtml = empleadosConCronologico
        .map((emp, idx) =>
            `<button class="tab-btn ${idx === 0 ? 'active' : ''}" data-empleado="${escHtml(emp)}">
                ${emp === 'Cronológico' ? '📅 Cronológico' : escHtml(emp)}
            </button>`
        )
        .join('');

    const tabsEl = document.getElementById('tabs');
    tabsEl.innerHTML = tabsHtml;

    tabsEl.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            pestanaActiva = btn.dataset.empleado;
            activarPestana(pestanaActiva);
        });
    });
}

function crearContenidoPestanas(porEmpleado, empleados) {
    const contentHtml = empleados
        .map(emp => {
            const fichajes = porEmpleado[emp];
            const filas = fichajes
                .map(f => `
                    <tr>
                        <td class="fecha">${escHtml(f.fecha)}</td>
                        <td class="hora">${escHtml(f.hora)}</td>
                        <td>
                            <span class="tipo ${escHtml(f.tipo)}">
                                ${escHtml(getTipoLabel(f.tipo))}
                            </span>
                        </td>
                    </tr>
                `)
                .join('');

            return `
                <div class="tab-content" data-tab="${escHtml(emp)}">
                    <table>
                        <thead>
                            <tr>
                                <th>Fecha</th>
                                <th>Hora</th>
                                <th>Tipo</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${filas}
                        </tbody>
                    </table>
                </div>
            `;
        })
        .join('');

    document.getElementById('tabsContent').innerHTML += contentHtml;
}

function getTipoLabel(tipo) {
    const labels = {
        'entrada': 'Entrada',
        'salida': 'Salida',
        'inicio_descanso': 'Inicio Descanso',
        'fin_descanso': 'Fin Descanso'
    };
    return labels[tipo] || tipo;
}

function configurarModal() {
    document.getElementById('btnModalCancel').addEventListener('click', () => {
        document.getElementById('modalConfirmacion').classList.remove('visible');
    });

    document.getElementById('btnModalConfirmar').addEventListener('click', () => {
        if (callbackModal) {
            callbackModal();
        }
        document.getElementById('modalConfirmacion').classList.remove('visible');
    });
}

function mostrarModal(titulo, mensaje, callback) {
    document.getElementById('modalTitulo').textContent = titulo;
    document.getElementById('modalMensaje').textContent = mensaje;
    callbackModal = callback;
    document.getElementById('modalConfirmacion').classList.add('visible');
}

function configurarFiltros() {
    let espera = null;
    document.getElementById('filtroCentro')?.addEventListener('change', pintarRegistros);
    document.getElementById('filtroEmpleado')?.addEventListener('input', () => {
        clearTimeout(espera);
        espera = setTimeout(pintarRegistros, 200);
    });
    // Las fechas se piden al servidor: puede haber meses que aún no están cargados.
    document.getElementById('filtroFechaDesde')?.addEventListener('change', () => cargarRegistros({ aviso: true }));
    document.getElementById('filtroFechaHasta')?.addEventListener('change', () => cargarRegistros({ aviso: true }));
    document.getElementById('btnLimpiarFiltros')?.addEventListener('click', limpiarFiltros);
}

function limpiarFiltros() {
    document.getElementById('filtroCentro').value = '';
    document.getElementById('filtroEmpleado').value = '';
    ponerRangoPorDefecto();
    cargarRegistros({ aviso: true });
}

function configurarBotones() {
    document.getElementById('btnVolver').addEventListener('click', () => {
        window.location.href = 'index.html';
    });

    document.getElementById('btnHorasMes')?.addEventListener('click', () => {
        window.location.href = 'horas-mes.html';
    });

    document.getElementById('btnTareasAdmin')?.addEventListener('click', () => {
        window.location.href = 'tareas-admin.html';
    });

    document.getElementById('btnResumenDia')?.addEventListener('click', () => {
        window.location.href = 'resumen-dia.html';
    });

    document.getElementById('btnPinAdmin')?.addEventListener('click', window.gestionarPinAdmin);

    document.getElementById('btnPanel')?.addEventListener('click', () => {
        const centro = document.getElementById('filtroCentro')?.value || '';
        window.location.href = 'panel.html' + (centro ? `?centro=${encodeURIComponent(centro)}` : '');
    });

    document.getElementById('btnMantenimiento')?.addEventListener('click', () => {
        const centro = document.getElementById('filtroCentro')?.value || '';
        window.location.href = 'mantenimiento.html' + (centro ? `?centro=${encodeURIComponent(centro)}` : '');
    });

    document.getElementById('btnCajaAdmin')?.addEventListener('click', () => {
        const centro = document.getElementById('filtroCentro')?.value || '';
        window.location.href = 'caja-admin.html' + (centro ? `?centro=${encodeURIComponent(centro)}` : '');
    });

    document.getElementById('btnRedLocal')?.addEventListener('click', window.abrirRedLocal);
    document.getElementById('btnRedCerrar')?.addEventListener('click', () => {
        document.getElementById('modalRed').style.display = 'none';
    });
    document.getElementById('btnRedAutorizar')?.addEventListener('click', window.autorizarRed);
    document.getElementById('redCentro')?.addEventListener('change', window.cargarEstadoRed);

    document.getElementById('btnHabCerrar')?.addEventListener('click', window.cerrarHorarioHabitual);
    document.getElementById('btnHabGuardar')?.addEventListener('click', window.guardarHorarioHabitual);
    document.getElementById('modalHabitual')?.addEventListener('click', (e) => {
        if (e.target.id === 'modalHabitual') window.cerrarHorarioHabitual();
    });

    document.getElementById('btnEmpleados').addEventListener('click', () => {
        const panel = document.getElementById('panelEmpleados');
        panel.classList.toggle('visible');
        if (panel.classList.contains('visible')) {
            cargarCentros();
            renderEmpleados();
        }
    });
    // Desde el menú de gerencia, «Equipo» abre directamente la gestión de empleados.
    if (new URLSearchParams(location.search).get('seccion') === 'empleados') {
        document.getElementById('btnEmpleados').click();
        document.getElementById('panelEmpleados')?.scrollIntoView({ block: 'start' });
    }

    configurarFormEmpleados();

    document.getElementById('btnExportarExcel').addEventListener('click', () => {
        const f = filtrosElegidos();
        const es = (d) => d.split('-').reverse().join('/');
        const que = [
            f.desde ? `desde el ${es(f.desde)}` : '',
            f.hasta ? `hasta el ${es(f.hasta)}` : '',
            f.centro ? `de ${f.centro}` : '',
            f.empleado.trim() ? `con «${f.empleado.trim()}» en el nombre` : '',
        ].filter(Boolean).join(', ');
        mostrarModal(
            '📥 Exportar a Excel',
            `¿Descargar en Excel los registros ${que || '(todos)'}?`,
            exportarExcel
        );
    });


    document.getElementById('btnLogout').addEventListener('click', () => {
        mostrarModal(
            '🚪 Cerrar sesión',
            '¿Deseas cerrar tu sesión?',
            logout
        );
    });

    document.getElementById('btnHorarios')?.addEventListener('click', () => {
        const panel = document.getElementById('panelHorarios');
        panel.classList.toggle('visible');
        if (panel.classList.contains('visible')) cargarHorarios();
    });
    document.getElementById('btnRecargarHorarios')?.addEventListener('click', cargarHorarios);
    document.getElementById('filtroEstadoHorario')?.addEventListener('change', cargarHorarios);

    document.getElementById('btnSolicitudes')?.addEventListener('click', () => {
        const panel = document.getElementById('panelSolicitudes');
        panel.classList.toggle('visible');
        if (panel.classList.contains('visible')) cargarSolicitudes();
    });
    document.getElementById('btnRecargarSolicitudes')?.addEventListener('click', cargarSolicitudes);
    document.getElementById('filtroEstadoSolicitud')?.addEventListener('change', cargarSolicitudes);
    document.getElementById('btnIrEncargado')?.addEventListener('click', () => {
        window.location.href = 'horario-encargado.html';
    });
}

function logout() {
    window.SesionGestion.cerrar();
    window.location.href = '/';
}

/** La librería de Excel se baja solo cuando se exporta. */
function cargarXlsx() {
    if (window.XLSX) return Promise.resolve();
    return new Promise((ok, mal) => {
        const script = document.createElement('script');
        script.src = '/vendor/xlsx.mini.min.js';
        script.onload = ok;
        script.onerror = () => { script.remove(); mal(new Error('sin librería')); };
        document.head.appendChild(script);
    });
}

let exportando = false;

async function exportarExcel() {
    if (exportando) return;
    exportando = true;
    const filtros = filtrosElegidos();
    mostrarMensaje('⏳ Generando archivo Excel...', 'info');
    try {
        // Se pide de nuevo y entero, página a página: en pantalla puede no caber todo.
        const [{ filas }] = await Promise.all([cargarPaginas(pedirFichajes, filtros), cargarXlsx()]);
        escribirExcel(filtrar(filas, filtros));
    } catch (error) {
        console.error('Error al exportar:', error);
        mostrarMensaje('✗ No se ha podido exportar. No se ha descargado nada.', 'error');
    } finally {
        exportando = false;
    }
}

function escribirExcel(filas) {
    if (filas.length === 0) {
        mostrarMensaje('✗ No hay datos para exportar', 'error');
        return;
    }

    const workbook = XLSX.utils.book_new();
    const porEmpleado = {};
    
    filas.forEach(f => {
        if (!porEmpleado[f.empleado]) {
            porEmpleado[f.empleado] = [];
        }
        porEmpleado[f.empleado].push({
            Fecha: f.fecha,
            Hora: f.hora,
            Tipo: getTipoLabel(f.tipo)
        });
    });

    Object.keys(porEmpleado).sort().forEach(empleado => {
        const datos = porEmpleado[empleado];
        const worksheet = XLSX.utils.json_to_sheet(datos);
        worksheet['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 15 }];
        XLSX.utils.book_append_sheet(workbook, worksheet, empleado.substring(0, 31));
    });

    const resumen = Object.keys(porEmpleado).map(emp => ({
        Empleado: emp,
        'Total Registros': porEmpleado[emp].length,
        'Último Registro': porEmpleado[emp][0].Hora
    }));

    const resumenSheet = XLSX.utils.json_to_sheet(resumen);
    resumenSheet['!cols'] = [{ wch: 20 }, { wch: 15 }, { wch: 15 }];
    XLSX.utils.book_append_sheet(workbook, resumenSheet, 'Resumen');

    const fecha = new Date().toISOString().split('T')[0];
    XLSX.writeFile(workbook, `Fichaje_${fecha}.xlsx`);

    mostrarMensaje('✓ Archivo exportado correctamente', 'success');
}

let relojMensaje = null;
function mostrarMensaje(texto, tipo) {
    const msgEl = document.getElementById('message');
    msgEl.textContent = texto;
    msgEl.className = `message ${tipo}`;
    clearTimeout(relojMensaje);
    relojMensaje = setTimeout(() => {
        msgEl.className = 'message';
    }, tipo === 'error' ? 8000 : 3000);
}

/**
 * Cuando la lista falla, se pregunta a la API qué hay dentro y cuánto tarda.
 * Un mensaje de error que no dice nada obliga a suponer, y suponer ya nos ha
 * costado varias vueltas en este mismo panel.
 */
async function diagnosticarHorarios() {
    const el = document.getElementById('diagHorarios');
    if (!el) return;
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 25000);
    try {
        const t0 = Date.now();
        const res = await fetch('/api/horarios?diagnostico=1', { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(to);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json();
        const estados = (d.por_estado || []).map(e => `${e.estado || 'sin estado'}: ${e.n}`).join(' · ');
        el.textContent = `${d.filas} horarios guardados (${estados}). `
            + `Preparar esquema: ${d.ms_esquema} ms · consultas: ${d.ms_consultas} ms · total ida y vuelta: ${Date.now() - t0} ms.`;
    } catch (e) {
        clearTimeout(to);
        el.textContent = e?.name === 'AbortError'
            ? 'La API de horarios no responde en 25 s: el problema está en el servidor, no en esta pantalla.'
            : `No se ha podido diagnosticar (${e.message}).`;
    }
}

async function cargarHorarios() {
    const estado = document.getElementById('filtroEstadoHorario')?.value || 'pendiente';
    const contenido = document.getElementById('horariosContenido');
    if (!contenido) return;
    contenido.innerHTML = '<p style="color:#9ca3af;font-size:13px">Cargando semanas...</p>';

    const centroSel = document.getElementById('filtroCentro')?.value || '';
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 25000);

    try {
        // Solo el recuento por semana: una fila por semana, no todos los
        // turnos. El detalle se baja al abrir la semana que se va a validar.
        const url = `/api/horarios?resumen=semanas&estado=${encodeURIComponent(estado)}`
            + (centroSel ? `&centro=${encodeURIComponent(centroSel)}` : '');
        const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(to);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const semanas = await res.json();

        if (!semanas.length) {
            contenido.innerHTML = `<p style="color:#9ca3af;font-size:13px">No hay horarios con estado "${escHtml(estado)}"${centroSel ? ` en ${escHtml(centroSel)}` : ''}.</p>`;
            return;
        }

        contenido.innerHTML = semanas.map((s, i) => `
            <div class="horario-grupo" data-semana-idx="${i}">
                <div class="horario-grupo-header">
                    <span class="horario-grupo-titulo">📅 ${escHtml(s.semana)} • ${escHtml(s.centro || 'Sin centro')}</span>
                    <div class="horario-grupo-acciones">
                        <button class="btn-validar" style="background:#6b7280" data-abrir="${i}">Ver turnos</button>
                        ${estado === 'pendiente' ? `
                            <button class="btn-validar" data-validar="${i}">✓ Validar</button>
                            <button class="btn-rechazar" data-rechazar="${i}">✗ Rechazar</button>` : ''}
                    </div>
                </div>
                <div style="font-size:13px;color:#6b7280;padding:4px 0">
                    ${Number(s.turnos)} turno${Number(s.turnos) !== 1 ? 's' : ''} ·
                    ${Number(s.personas)} persona${Number(s.personas) !== 1 ? 's' : ''} ·
                    ${escHtml(String(s.desde).slice(5))} → ${escHtml(String(s.hasta).slice(5))}
                </div>
                <div class="detalle-semana" id="det-${i}"></div>
            </div>`).join('');

        contenido.querySelectorAll('[data-abrir]').forEach(b => b.addEventListener('click', () => {
            const s = semanas[+b.dataset.abrir];
            const caja = document.getElementById(`det-${b.dataset.abrir}`);
            if (caja.innerHTML) { caja.innerHTML = ''; b.textContent = 'Ver turnos'; return; }
            b.textContent = 'Ocultar';
            cargarDetalleSemana(s, estado, caja);
        }));
        contenido.querySelectorAll('[data-validar]').forEach(b => b.addEventListener('click', () => {
            const s = semanas[+b.dataset.validar];
            window.validarHorario(s.semana, s.centro, 'validado', b);
        }));
        contenido.querySelectorAll('[data-rechazar]').forEach(b => b.addEventListener('click', () => {
            const s = semanas[+b.dataset.rechazar];
            window.validarHorario(s.semana, s.centro, 'rechazado', b);
        }));
    } catch (err) {
        clearTimeout(to);
        const motivo = err?.name === 'AbortError'
            ? 'La consulta ha tardado demasiado.'
            : `Error al cargar horarios (${escHtml(err.message)}).`;
        contenido.innerHTML =
            `<p style="color:#ef4444;font-size:13px">${motivo}
             <button id="btnReintentarHorarios" style="background:none;border:none;color:#2563eb;cursor:pointer;text-decoration:underline;font-size:13px;padding:0">Reintentar</button></p>
             <p id="diagHorarios" style="color:#9ca3af;font-size:12px;margin-top:6px">Comprobando qué pasa…</p>`;
        document.getElementById('btnReintentarHorarios')?.addEventListener('click', cargarHorarios);
        diagnosticarHorarios();
    }
}

/** Los turnos de UNA semana, solo cuando se piden. */
async function cargarDetalleSemana(s, estado, caja) {
    caja.innerHTML = '<p style="color:#9ca3af;font-size:13px">Cargando turnos...</p>';
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 25000);
    try {
        const url = `/api/horarios?semana=${encodeURIComponent(s.semana)}`
            + `&centro=${encodeURIComponent(s.centro || '')}`
            + `&estado=${encodeURIComponent(estado)}&limite=400`;
        const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(to);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const filas = await res.json();

        if (!filas.length) { caja.innerHTML = '<p style="color:#9ca3af;font-size:13px">Sin turnos.</p>'; return; }

        const diasSemana = ['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'];
        caja.innerHTML = `
            <table class="horario-tabla">
                <thead><tr><th>Empleado</th><th>Día</th><th>Horario</th><th>Estado</th></tr></thead>
                <tbody>${filas.map(h => {
                    const diaIdx = (new Date(h.fecha + 'T00:00:00').getDay() + 6) % 7;
                    return `<tr>
                        <td><strong>${escHtml(h.empleado)}</strong></td>
                        <td>${diasSemana[diaIdx]} ${escHtml(String(h.fecha).slice(5))}</td>
                        <td style="font-family:monospace">${escHtml(h.hora_entrada)} – ${escHtml(h.hora_salida)}</td>
                        <td><span class="badge-estado badge-${escHtml(h.estado)}">${escHtml(h.estado)}</span></td>
                    </tr>`;
                }).join('')}</tbody>
            </table>`;
    } catch (err) {
        clearTimeout(to);
        caja.innerHTML = `<p style="color:#ef4444;font-size:13px">${
            err?.name === 'AbortError' ? 'Los turnos han tardado demasiado.' : `Error: ${escHtml(err.message)}`}</p>`;
    }
}

let decidiendoSemana = false;

window.validarHorario = async function(semana, centro, estado, boton) {
    if (decidiendoSemana) return;
    decidiendoSemana = true;
    if (boton) boton.disabled = true;
    try {
        // Cambia la semana entera (no solo lo pendiente): se cuenta a todos los que tienen turno.
        const lectura = await fetch(`/api/horarios?semana=${encodeURIComponent(semana)}`
            + `&centro=${encodeURIComponent(centro || '')}&limite=3000`, { cache: 'no-store' });
        if (!lectura.ok) throw new Error();
        const propios = (await lectura.json())
            .filter(h => String(h.centro || '').trim().toLowerCase() === String(centro || '').trim().toLowerCase());
        const n = new Set(propios.map(h => String(h.empleado).trim())).size;
        const personas = `${n} persona${n !== 1 ? 's' : ''}`;
        const cual = `la semana ${semana.split('-W')[1] || semana} de ${centro || 'sin centro'}`;
        const pregunta = estado === 'validado'
            ? `¿Validar ${cual}?\n\nQueda publicada y se avisa en el móvil a ${personas}.`
            : `¿Rechazar ${cual}?\n\nSus turnos (${personas}) quedan rechazados. No se avisa a nadie.`;
        if (!confirm(pregunta)) return;

        const enviar = (confirmar) => fetch('/api/horarios', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
            body: JSON.stringify({ semana, centro, estado, ...(confirmar ? { confirmar: true } : {}) })
        });
        let res = await enviar(false);
        if (siNoAutorizado(res, 'login.html')) return;
        let datos = res.ok ? {} : await res.json().catch(() => ({}));
        // 409: la semana incumple reglas del equipo. Se enseñan y, si aun así se quiere, se confirma.
        if (res.status === 409 && datos.incidencias?.length) {
            const n = datos.incidencias.length;
            const lista = datos.incidencias.map(i => `· ${i.texto || i.mensaje || i.detalle || i.codigo}`).join('\n');
            if (!confirm(`Todavía sin publicar: ${n === 1 ? 'una regla sin cumplir' : `${n} reglas sin cumplir`}\n\n`
                + `${lista}\n\n¿Publicar igualmente?`)) {
                mostrarMensaje('Sin publicar. No se ha avisado a nadie.', 'error');
                return;
            }
            res = await enviar(true);
            if (siNoAutorizado(res, 'login.html')) return;
            datos = res.ok ? {} : await res.json().catch(() => ({}));
        }
        if (!res.ok) throw new Error(datos.error || '');
        mostrarMensaje(`✓ Semana ${estado === 'validado' ? 'validada' : 'rechazada'} correctamente`, 'success');
        await cargarHorarios();
    } catch (e) {
        mostrarMensaje(`✗ ${e.message || 'Error al actualizar el horario'}`, 'error');
    } finally {
        decidiendoSemana = false;
        if (boton) boton.disabled = false;
    }
};

const SOL_TIPO_LABEL = {
    crear: 'Añadir',
    modificar: 'Cambiar hora',
    eliminar: 'Eliminar',
};

function describirCambio(s) {
    const tipoFichaje = escHtml(getTipoLabel(s.tipo_fichaje));
    const orig = escHtml(s.hora_original || '—');
    const prop = escHtml(s.hora_propuesta || '—');
    if (s.tipo_solicitud === 'crear') {
        return `Añadir <strong>${tipoFichaje}</strong> a las <ins>${prop}</ins>`;
    }
    if (s.tipo_solicitud === 'eliminar') {
        return `Eliminar <strong>${tipoFichaje}</strong> (${orig})`;
    }
    return `<strong>${tipoFichaje}</strong>: <del>${orig}</del> → <ins>${prop}</ins>`;
}

async function cargarSolicitudes() {
    const estado = document.getElementById('filtroEstadoSolicitud')?.value || 'pendiente';
    const contenido = document.getElementById('solicitudesContenido');
    if (!contenido) return;
    contenido.innerHTML = '<p style="color:#9ca3af;font-size:13px">Cargando...</p>';

    try {
        const res = await fetch(`/api/solicitudes?estado=${encodeURIComponent(estado)}`);
        if (!res.ok) throw new Error();
        const solicitudes = await res.json();

        if (solicitudes.length === 0) {
            contenido.innerHTML = `<p style="color:#9ca3af;font-size:13px">No hay solicitudes con estado "${escHtml(estado)}".</p>`;
            return;
        }

        const filas = solicitudes.map(s => {
            const acciones = s.estado === 'pendiente' ? `
                <div class="horario-grupo-acciones">
                    <button class="btn-validar" onclick="resolverSolicitud(${Number(s.id)},'aprobada')">✓ Aprobar</button>
                    <button class="btn-rechazar" onclick="resolverSolicitud(${Number(s.id)},'rechazada')">✗ Rechazar</button>
                </div>` : `<span class="badge-estado badge-${escHtml(s.estado)}">${escHtml(s.estado)}</span>`;
            const nota = s.nota_admin ? `<div class="sol-motivo">Nota: ${escHtml(s.nota_admin)}</div>` : '';
            return `<tr>
                <td><strong>${escHtml(s.empleado)}</strong><div class="fecha">${escHtml(s.fecha)}</div></td>
                <td><span class="badge-estado badge-pendiente">${escHtml(SOL_TIPO_LABEL[s.tipo_solicitud] || s.tipo_solicitud)}</span></td>
                <td class="sol-cambio">${describirCambio(s)}</td>
                <td><div>${escHtml(s.motivo)}</div>${nota}</td>
                <td>${acciones}</td>
            </tr>`;
        }).join('');

        contenido.innerHTML = `
            <div class="horario-grupo">
                <table class="horario-tabla">
                    <thead><tr><th>Empleado</th><th>Tipo</th><th>Cambio</th><th>Motivo</th><th></th></tr></thead>
                    <tbody>${filas}</tbody>
                </table>
            </div>`;
    } catch {
        contenido.innerHTML = '<p style="color:#ef4444;font-size:13px">Error al cargar solicitudes.</p>';
    }
}

window.resolverSolicitud = function(id, estado) {
    const titulo = estado === 'aprobada' ? '✓ Aprobar solicitud' : '✗ Rechazar solicitud';
    const mensaje = estado === 'aprobada'
        ? 'Se aplicará el cambio al fichaje del empleado. ¿Confirmar?'
        : 'La solicitud quedará rechazada y el fichaje no cambiará. ¿Confirmar?';
    mostrarModal(titulo, mensaje, async () => {
        let nota_admin = '';
        if (estado === 'rechazada') {
            nota_admin = window.prompt('Nota para el empleado (opcional):') || '';
        }
        try {
            const res = await fetch('/api/solicitudes', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-Auth-Token': tokenAdmin() },
                body: JSON.stringify({ id, estado, nota_admin })
            });
            if (siNoAutorizado(res, 'login.html')) return;
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '');
            mostrarMensaje(`✓ Solicitud ${estado === 'aprobada' ? 'aprobada' : 'rechazada'} correctamente`, 'success');
            cargarSolicitudes();
            if (estado === 'aprobada') cargarDatosEnTiempoReal();
        } catch (e) {
            mostrarMensaje(`✗ ${e.message || 'Error al resolver la solicitud'}`, 'error');
        }
    });
};
