// Pedir días — pantalla del empleado (ver api/_horarios-modulos.js, módulos mis-dias, preferencias y push).

const API = '/api/horarios';
const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const OPCIONES_PREF = [['manana', 'Mañana'], ['tarde', 'Tarde'], ['librar', 'Librar'], ['igual', 'Da igual']];
// Lo habitual (preferencias) se enseña en gris en cada día de la semana: una sola tabla para pedir.
const TEXTO_HABITUAL = { manana: 'Sueles preferir mañana', tarde: 'Sueles preferir tarde', librar: 'Sueles preferir librar' };
const BOTON_HABITUAL = { manana: 'manana', tarde: 'tarde', librar: 'libre' };

/** 1 = lunes … 7 = domingo, como guarda las preferencias la API. */
function diaSemanaIso(fecha) {
    const d = new Date(`${fecha}T12:00:00Z`).getUTCDay();
    return String(d === 0 ? 7 : d);
}

let estado = null;
let prefs = {};

/** Sesión que el servidor ya no acepta (p. ej. le cambiaron el PIN): se olvida para que «entrar» pida el PIN otra vez. */
function olvidarSesionCaducada() {
    try {
        localStorage.removeItem('sesionEmpleado');
        sessionStorage.setItem('avisoPin', 'Tu sesión ya no vale (puede que te hayan cambiado el PIN). Entra otra vez.');
    } catch {}
}

function sesion() {
    try {
        const s = JSON.parse(localStorage.getItem('sesionEmpleado') || 'null');
        return s && s.sesion ? s : null;
    } catch { return null; }
}

async function api(metodo, query, cuerpo) {
    const r = await fetch(`${API}?${new URLSearchParams(query)}`, {
        method: metodo,
        headers: { 'Content-Type': 'application/json', 'x-sesion-empleado': sesion()?.sesion || '' },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        cache: 'no-store',
    });
    let datos = {};
    try { datos = await r.json(); } catch { /* sin cuerpo */ }
    return { ok: r.ok, status: r.status, datos };
}

function toast(texto) {
    const t = document.getElementById('toast');
    t.textContent = texto;
    t.classList.add('visible');
    clearTimeout(toast.temporizador);
    toast.temporizador = setTimeout(() => t.classList.remove('visible'), 3200);
}

const mostrar = (id, si) => document.getElementById(id).classList.toggle('hidden', !si);

function nombreDia(fecha) {
    const d = new Date(`${fecha}T12:00:00Z`);
    return d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', timeZone: 'UTC' });
}

function rangoSemana(lunes) {
    const ini = new Date(`${lunes}T12:00:00Z`);
    const fin = new Date(ini);
    fin.setUTCDate(fin.getUTCDate() + 6);
    const f = (d) => d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    if (ini.getUTCMonth() === fin.getUTCMonth()) return `${ini.getUTCDate()} al ${f(fin)}`;
    return `${f(ini)} al ${f(fin)}`;
}

function pintarSemana() {
    const s = estado.semana;
    mostrar('semanaCard', !!s);
    mostrar('sinSemana', !s);
    if (!s) {
        const p = estado.proxima;
        document.getElementById('proxima').textContent = p
            ? `El plazo para la semana del ${rangoSemana(p.lunes)} abre el ${new Date(Number(p.abre_en)).toLocaleString('es-ES', { weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' })}. Te llegará un aviso.`
            : 'Cuando se abra el plazo de la próxima semana te llegará un aviso.';
        return;
    }
    document.getElementById('semanaTitulo').textContent = `Semana del ${rangoSemana(s.lunes)}`;
    document.getElementById('semanaPlazo').textContent = `Puedes pedir hasta el ${s.cierra_texto}.` +
        (estado.tieneFicha ? '' : ' Gerencia aún no te ha dado de alta en los horarios.');
    const tieneLibre = estado.mias.some((p) => p.tipo === 'libre');
    const cont = document.getElementById('dias');
    cont.innerHTML = '';
    for (const d of estado.dias) {
        const mia = estado.mias.find((p) => p.fecha === d.fecha);
        const pref = estado.preferencias?.[diaSemanaIso(d.fecha)];
        const habitual = TEXTO_HABITUAL[pref] ? pref : null;
        const div = document.createElement('div');
        div.className = 'dia' + (mia ? ' mio' : '');
        const textoPlazas = d.quedan > 0 ? `Quedan ${d.quedan} ${d.quedan === 1 ? 'plaza' : 'plazas'} para librar` : 'Completo para librar';
        div.innerHTML = `
            <div class="dia-cab">
                <span class="dia-nombre">${nombreDia(d.fecha)}</span>
                <span class="plazas ${d.quedan > 0 ? '' : 'completo'}">${textoPlazas}</span>
            </div>
            ${habitual && !mia ? `<div class="habitual">${TEXTO_HABITUAL[habitual]}</div>` : ''}
            <div class="opciones">
                <button type="button" class="op" data-tipo="libre">Librar</button>
                <button type="button" class="op" data-tipo="manana">Mañana</button>
                <button type="button" class="op" data-tipo="tarde">Tarde</button>
            </div>`;
        div.querySelectorAll('.op').forEach((b) => {
            const tipo = b.dataset.tipo;
            if (mia && mia.tipo === tipo) {
                b.classList.add('elegida', tipo);
                b.textContent = `${b.textContent} ✓`;
                b.title = 'Toca para quitarla';
                b.addEventListener('click', () => quitar(mia.id));
                return;
            }
            if (!mia && habitual && BOTON_HABITUAL[habitual] === tipo) b.classList.add('sugerida');
            const bloqueado = !estado.tieneFicha || !!mia || (tipo === 'libre' && (d.quedan <= 0 || tieneLibre));
            b.disabled = bloqueado;
            b.addEventListener('click', () => pedir(d.fecha, tipo));
        });
        cont.appendChild(div);
    }
}

function pintarPreferencias() {
    mostrar('prefsCard', true);
    // Plegado si hay semana abierta (lo principal es pedir); abierto si no, porque es lo único que se puede hacer.
    if (!pintarPreferencias.hecho) document.getElementById('prefsCard').open = !estado.semana;
    pintarPreferencias.hecho = true;
    prefs = { ...estado.preferencias };
    const cont = document.getElementById('prefs');
    cont.innerHTML = '';
    DIAS_SEMANA.forEach((nombre, i) => {
        const dia = String(i + 1);
        const fila = document.createElement('div');
        fila.className = 'pref';
        fila.innerHTML = `<span class="pref-dia">${nombre.slice(0, 3)}</span><div class="segmento"></div>`;
        const seg = fila.querySelector('.segmento');
        for (const [valor, texto] of OPCIONES_PREF) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = texto;
            b.classList.toggle('activo', (prefs[dia] || 'igual') === valor);
            b.addEventListener('click', () => {
                prefs[dia] = valor;
                seg.querySelectorAll('button').forEach((x) => x.classList.toggle('activo', x === b));
                document.getElementById('btnGuardarPrefs').disabled = false;
            });
            seg.appendChild(b);
        }
        cont.appendChild(fila);
    });
}

async function cargar() {
    const s = sesion();
    if (!s) { mostrar('sinSesion', true); return; }
    document.getElementById('saludo').textContent = `Hola, ${s.nombre}`;
    const r = await api('GET', { modulo: 'mis-dias' });
    if (r.status === 401) { olvidarSesionCaducada(); mostrar('sinSesion', true); return; }
    if (!r.ok) { toast(r.datos.error || 'No se ha podido cargar. Prueba otra vez.'); return; }
    estado = r.datos;
    pintarSemana();
    pintarPreferencias();
    prepararAvisos();
}

async function pedir(fecha, tipo) {
    // Mientras se guarda, nada más se puede tocar: dos toques seguidos salían a la vez.
    document.querySelectorAll('#dias .op').forEach((b) => { b.disabled = true; });
    const r = await api('POST', { modulo: 'mis-dias' }, { fecha, tipo });
    toast(r.ok ? (tipo === 'libre' ? 'Día libre reservado' : 'Apuntado') : (r.datos.error || 'No se ha podido.'));
    await cargar();
}

async function quitar(id) {
    const r = await api('DELETE', { modulo: 'mis-dias', id });
    toast(r.ok ? 'Petición quitada' : (r.datos.error || 'No se ha podido.'));
    await cargar();
}

async function guardarPreferencias() {
    const b = document.getElementById('btnGuardarPrefs');
    b.disabled = true;
    const r = await api('PUT', { modulo: 'preferencias' }, prefs);
    toast(r.ok ? 'Guardado' : (r.datos.error || 'No se ha podido guardar.'));
    if (!r.ok) { b.disabled = false; return; }
    estado.preferencias = { ...prefs };
    pintarSemana();
}

// ── Avisos (web push) ──────────────────────────────────────────────────────────────────────
const esIphone = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
const instalada = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function claveBinaria(base64) {
    const relleno = '='.repeat((4 - (base64.length % 4)) % 4);
    const crudo = atob((base64 + relleno).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from([...crudo].map((c) => c.charCodeAt(0)));
}

async function prepararAvisos() {
    mostrar('avisosCard', true);
    const boton = document.getElementById('btnAvisos');
    const texto = document.getElementById('avisosEstado');
    const soporta = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    mostrar('btnProbarAviso', false);
    mostrar('guiaIphone', esIphone() && !instalada());
    if (!estado.clavePush) { texto.textContent = 'Los avisos aún no están activados en la app.'; mostrar('btnAvisos', false); return; }
    if (!soporta) {
        texto.textContent = esIphone() ? 'Instala la app para recibir avisos:' : 'Este navegador no admite avisos. Prueba con Chrome o Safari.';
        mostrar('btnAvisos', false);
        return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === 'granted') {
        texto.textContent = 'Avisos activados en este móvil ✓';
        mostrar('btnProbarAviso', true);
        boton.textContent = 'Desactivar avisos';
        boton.onclick = async () => {
            await api('DELETE', { modulo: 'push' }, { endpoint: sub.endpoint });
            await sub.unsubscribe();
            toast('Avisos desactivados');
            prepararAvisos();
        };
    } else if (Notification.permission === 'denied') {
        texto.textContent = 'Tienes los avisos bloqueados para esta app. Actívalos en los ajustes del móvil.';
        mostrar('btnAvisos', false);
    } else {
        boton.textContent = 'Activar avisos';
        boton.onclick = activarAvisos;
    }
}

async function probarAviso() {
    const b = document.getElementById('btnProbarAviso');
    b.disabled = true;
    const r = await api('POST', { modulo: 'push', accion: 'prueba' });
    toast(r.ok ? 'Enviado. Si no salta, mira las notificaciones del móvil.' : (r.datos.error || 'No se ha podido enviar.'));
    setTimeout(() => { b.disabled = false; }, 5000);
}

async function activarAvisos() {
    try {
        const permiso = await Notification.requestPermission();
        if (permiso !== 'granted') { toast('Sin permiso no te podemos avisar'); return prepararAvisos(); }
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claveBinaria(estado.clavePush) });
        const r = await api('POST', { modulo: 'push' }, { suscripcion: sub.toJSON() });
        toast(r.ok ? 'Avisos activados' : 'No se han podido activar');
    } catch (e) {
        toast('No se han podido activar los avisos');
    }
    prepararAvisos();
}

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('btnVolver').addEventListener('click', () => { window.location.href = '/'; });
    document.getElementById('btnGuardarPrefs').addEventListener('click', guardarPreferencias);
    document.getElementById('btnProbarAviso').addEventListener('click', probarAviso);
    cargar();
});
