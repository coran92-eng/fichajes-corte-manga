/* Cada uno coge y cambia sus vacaciones; gerencia las aprueba. Las reglas están en api/_vacaciones-equipo.js. */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fecha = (f, o) => new Date(`${f}T12:00:00`).toLocaleDateString('es-ES', o).replace(/\./g, '');
const corta = (f) => fecha(f, { day: 'numeric', month: 'short' });
const tramo = (a, b) => (a === b ? fecha(a, { weekday: 'long', day: 'numeric', month: 'short' }) : `${corta(a)} – ${corta(b)}`);
/** «19 – 25 jul», «28 jun – 4 jul». */
const semanaCorta = (a, b) => (a.slice(0, 7) === b.slice(0, 7) ? `${Number(a.slice(8))} – ${corta(b)}` : `${corta(a)} – ${corta(b)}`);
const delAl = (a, b) => (a === b ? `el ${corta(a)}` : `del ${corta(a)} al ${corta(b)}`);
const num = (n) => String(n).replace('.', ',');
const CLASE = { semana: 'Semana completa', sueltos: 'Días sueltos', compensacion: 'Compensación de festivos' };
const ESTADO = { pendiente: ['Esperando respuesta', 'c-ambar'], aprobada: ['Aprobado', 'c-verde'], rechazada: ['No aprobado', 'c-rojo'], anulada: ['Anulado', 'c-gris'] };
const sesion = (() => { try { return JSON.parse(localStorage.getItem('sesionEmpleado') || 'null'); } catch { return null; } })();
let datos = null;
let anio = 0;
/** Lo que está cambiando de sitio (uno de sus trozos), o null si coge algo nuevo. */
let origen = null;
/** De entrada solo se ven las semanas que se pueden coger; «Todas» enseña también quién tiene las demás. */
let soloLibres = true;
/** Lo que se va a pedir desde la hoja. */
let pedido = null;

function toast(t) {
    const el = $('toast');
    el.textContent = t;
    el.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('visible'), 5000);
}

async function api(metodo, url, cuerpo) {
    try {
        const r = await fetch(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
        return { ok: r.ok, status: r.status, datos: await r.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, datos: { error: 'Sin conexión. Prueba otra vez.' } }; }
}

/** Sesión que el servidor ya no acepta (p. ej. le cambiaron el PIN): se olvida para que «entrar» pida el PIN otra vez. */
function olvidarSesionCaducada() {
    try {
        localStorage.removeItem('sesionEmpleado');
        sessionStorage.setItem('avisoPin', 'Tu sesión ya no vale (puede que te hayan cambiado el PIN). Entra otra vez.');
    } catch { /* sin almacenamiento */ }
}
const soloTexto = (t) => { $('contenido').innerHTML = `<div class="card"><div class="vacio">${esc(t)}</div></div>`; };
const sinSesion = () => { $('quien').textContent = ''; soloTexto('Entra con tu PIN en la pantalla de fichar, en tu móvil, para ver tus vacaciones.'); };

async function cargar() {
    const r = await api('GET', '/api/horarios?modulo=mis-vacaciones');
    if (r.status === 401) olvidarSesionCaducada();
    if (r.status === 401 || r.status === 403) return sinSesion();
    if (!r.ok) { $('quien').textContent = r.datos.error || 'No se pudo cargar.'; return; }
    datos = r.datos;
    $('quien').textContent = datos.nombre + (datos.centro ? ` · ${datos.centro}` : '');
    if (!datos.disponible) return soloTexto('En tu local las vacaciones se hablan con gerencia.');
    if (!datos.anios.some((a) => a.anio === anio)) anio = datos.anios[0].anio;
    pintar();
}

function pintar() {
    const i = datos.anios.findIndex((a) => a.anio === anio);
    const { saldo, semanas } = datos.anios[i];
    $('anios').classList.toggle('hidden', datos.anios.length < 2);
    $('anioTexto').textContent = anio;
    $('anioAntes').disabled = i === 0;
    $('anioDespues').disabled = i === datos.anios.length - 1;

    const dato = (t, v, mal) => `<div class="dato"><span>${t}</span><b class="${mal ? 'menos' : ''}">${v}</b></div>`;
    $('resumen').innerHTML = dato(`Te quedan en ${anio}`, `${num(saldo.quedan)} ${saldo.quedan === 1 ? 'día' : 'días'}`, saldo.quedan < 0)
        + dato('Semanas', `${saldo.semanas} de ${saldo.semanas_total}`) + dato('Días sueltos', `${saldo.sueltos} de ${saldo.sueltos_total}`, saldo.sueltos > saldo.sueltos_total);

    $('pedCard').classList.toggle('hidden', !datos.pedidas.length);
    $('pedidas').innerHTML = datos.pedidas.map((p) => {
        const [txt, cls] = ESTADO[p.estado] || [p.estado, 'c-gris'];
        const que = p.accion === 'quitar' ? `Quitar ${tramo(p.antes_desde, p.antes_hasta)}` : tramo(p.desde, p.hasta);
        const detalle = [p.accion === 'cambiar' ? `En vez de ${tramo(p.antes_desde, p.antes_hasta)}` : '', p.tipo === 'compensacion' ? 'Compensación de festivos' : '', p.nota].filter(Boolean).join(' · ');
        return `<div class="turno"><div class="que"><b>${esc(que)}</b>${detalle ? `<span class="linea">${esc(detalle)}</span>` : ''}</div>
            <div class="botones"><span class="chip ${cls}">${esc(txt)}</span>${p.estado === 'pendiente' ? `<button class="enlace" data-anular="${p.id}">Anular</button>` : ''}</div></div>`;
    }).join('');

    const mias = datos.mias.filter((m) => m.hasta >= `${anio}-01-01` && m.desde <= `${anio}-12-31`);
    $('mias').innerHTML = mias.length ? mias.map((m) => `<div class="turno"><div class="que"><b>${esc(tramo(m.desde, m.hasta))}</b><span class="linea">${CLASE[m.clase]}</span></div>
        <div class="botones">${m.pendiente ? '<span class="chip c-ambar">Cambio pedido</span>' : !m.se_puede ? '<span class="linea">Falta menos de un mes</span>'
            : `<button class="gris" data-cambiar="${datos.mias.indexOf(m)}">Cambiar</button><button class="rojo" data-quitar="${datos.mias.indexOf(m)}">Quitar</button>`}</div></div>`).join('')
        : `<div class="vacio">Aún no tienes nada cogido en ${anio}.</div>`;

    $('desdeCuando').textContent = `Con un mes de antelación: desde el ${corta(datos.minimo)}. ${SIN_LIBRAR}`;
    const libres = semanas.filter((x) => x.estado === 'libre');
    $('calTitulo').textContent = origen ? 'Elige la semana nueva' : `Semanas libres: ${libres.length}`;
    $('verLibres').setAttribute('aria-pressed', String(soloLibres));
    $('verTodas').setAttribute('aria-pressed', String(!soloLibres));
    $('leyenda').classList.toggle('hidden', soloLibres);
    const meses = new Map();
    for (const x of soloLibres ? libres : semanas.filter((x) => x.hasta >= datos.hoy && x.estado !== 'pronto')) {
        const m = fecha(x.desde, { month: 'long' });
        meses.set(m, [...(meses.get(m) || []), x]);
    }
    $('semanas').innerHTML = [...meses].map(([m, xs]) => `<h3 class="nombre-mes">${m}</h3>${soloLibres
        ? `<div class="libres">${xs.map((x) => `<button class="sem libre" type="button" data-semana="${x.desde}|${x.hasta}">${esc(semanaCorta(x.desde, x.hasta))}</button>`).join('')}</div>`
        : xs.map(filaSemana).join('')}`).join('') || '<div class="vacio">No quedan semanas libres este año.</div>';

    $('cambiando').classList.toggle('hidden', !origen);
    if (origen) $('cambiandoTexto').textContent = `Cambias la semana ${delAl(origen.desde, origen.hasta)}. Toca la nueva.`;
}
const max = (a, b) => (a > b ? a : b);
const min = (a, b) => (a < b ? a : b);
/** Coran, 30 dic 2026. El servidor lo comprueba (api/_horarios-reglas.js). */
const SIN_LIBRAR = 'El 24, 25 y 31 de diciembre y el 1 de enero no se pueden pedir.';
/** Una semana en «Todas»: libre para tocar, tuya, o cogida y por quién. */
function filaSemana(s) {
    // Quien no ocupa la semana entera sale con sus días: se ve por qué no se puede.
    const nombres = juntos(s.quien.filter((q) => !q.mio)).map((q) => q.quien + (q.desde > s.desde || q.hasta < s.hasta ? ` (${tramoCorto(q, s)})` : '') + (q.pendiente ? ', pedida' : ''));
    const texto = s.estado === 'libre' ? (origen ? 'Cambiar aquí' : 'Coger') : s.estado === 'mia' ? (s.quien.some((q) => q.pendiente) ? 'Pedida' : 'Tuya') : s.estado === 'cerrada' ? 'No se puede pedir' : nombres.join(' · ');
    const dentro = `<span>${esc(semanaCorta(s.desde, s.hasta))}</span><small>${esc(texto)}</small>`;
    return s.estado === 'libre' ? `<button class="sem libre" type="button" data-semana="${s.desde}|${s.hasta}">${dentro}</button>` : `<div class="sem ${s.estado}">${dentro}</div>`;
}
/** Dos tramos seguidos de la misma persona (un día de compensación pegado a sus vacaciones) se enseñan como uno. */
function juntos(lista) {
    const res = [];
    for (const q of [...lista].sort((a, b) => a.quien.localeCompare(b.quien) || a.desde.localeCompare(b.desde))) {
        const u = res[res.length - 1];
        const seguido = u && u.quien === q.quien && !u.pendiente === !q.pendiente && new Date(`${q.desde}T00:00:00Z`) - new Date(`${u.hasta}T00:00:00Z`) <= 86400000;
        if (seguido) u.hasta = max(u.hasta, q.hasta); else res.push({ ...q });
    }
    return res;
}
function tramoCorto(q, s) {
    const a = max(q.desde, s.desde);
    const b = min(q.hasta, s.hasta);
    return a === b ? corta(a) : `${corta(a)} – ${corta(b)}`;
}

/** Las horas de cada festivo trabajado se suman solas a la bolsa y se recuperan en días libres. */
function textoBolsa() {
    const b = datos.bolsa;
    const que = 'Los festivos de 2025 y 2026 los metes tú en «Mis horas». Desde el 1 de enero de 2027, si trabajas uno, las horas de tu horario de ese día se suman solas. Se recuperan en días libres.';
    if (!b) return que;
    return b.horas > 0 ? `${que} Tienes ${num(b.horas)} h.` : `${que} Ahora no te queda ninguna.`;
}

/** Abre la hoja para confirmar. Con `fechas` ya elegidas (una semana) no se enseñan los campos. */
function abrir({ titulo, sub, tipo, desde = '', hasta = '', elegir = false }) {
    pedido = { tipo, desde, hasta, elegir };
    $('hoja').reset();
    $('hojaTitulo').textContent = titulo;
    $('hojaSub').textContent = sub;
    $('campoFechas').classList.toggle('hidden', !elegir);
    for (const id of ['inDesde', 'inHasta']) { $(id).min = datos.minimo; $(id).max = `${datos.anios[datos.anios.length - 1].anio}-12-31`; $(id).required = elegir; }
    $('inDesde').value = desde;
    $('inHasta').value = hasta;
    $('error').classList.add('hidden');
    $('velo').classList.remove('hidden');
}
function cerrar() { $('velo').classList.add('hidden'); pedido = null; }
function dejar() { origen = null; pintar(); }

async function enviar(cuerpo) {
    const r = await api('POST', '/api/horarios?modulo=mis-vacaciones&accion=pedir', cuerpo);
    if (r.status === 401) { olvidarSesionCaducada(); sinSesion(); }
    return r;
}

$('hoja').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pedido) return;
    const desde = pedido.elegir ? $('inDesde').value : pedido.desde;
    const hasta = pedido.elegir ? $('inHasta').value : pedido.hasta;
    $('btnEnviar').disabled = true;
    const r = await enviar({
        accion: origen ? 'cambiar' : 'coger', tipo: pedido.tipo, desde, hasta, mensaje: $('inMensaje').value.trim(),
        ...(origen ? { antes_desde: origen.desde, antes_hasta: origen.hasta } : {}),
    });
    $('btnEnviar').disabled = false;
    // El porqué se queda en la hoja: con las fechas delante se corrige mejor.
    if (!r.ok) { $('error').textContent = r.datos.error || 'No se pudo pedir.'; $('error').classList.remove('hidden'); return; }
    origen = null;
    cerrar();
    toast('Pedido. Te avisamos cuando gerencia responda.');
    await cargar();
    scrollTo({ top: 0, behavior: 'smooth' });
});

$('contenido').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.semana) {
        const [desde, hasta] = b.dataset.semana.split('|');
        return abrir({
            titulo: origen ? 'Cambiar de semana' : 'Coger esta semana', tipo: 'vacaciones', desde, hasta,
            sub: origen ? `Dejas la semana ${delAl(origen.desde, origen.hasta)} y coges la ${delAl(desde, hasta)}.` : `${delAl(desde, hasta).replace('del', 'Del')}, de lunes a domingo.`,
        });
    }
    if (b.dataset.cambiar) {
        origen = datos.mias[Number(b.dataset.cambiar)];
        if (origen.clase === 'semana') { pintar(); $('cambiando').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
        return abrir({ titulo: `Cambiar ${CLASE[origen.clase].toLowerCase()}`, sub: `Ahora tienes ${delAl(origen.desde, origen.hasta)}. Elige las fechas nuevas.`, tipo: origen.tipo, desde: origen.desde, hasta: origen.hasta, elegir: true });
    }
    if (b.dataset.quitar) {
        const m = datos.mias[Number(b.dataset.quitar)];
        if (!confirm(`¿Quitar lo que tienes ${delAl(m.desde, m.hasta)}? Cuando gerencia lo apruebe, esos días quedan libres para otra persona.`)) return;
        b.disabled = true;
        const r = await enviar({ accion: 'quitar', tipo: m.tipo, antes_desde: m.desde, antes_hasta: m.hasta });
        toast(r.ok ? 'Pedido. Te avisamos cuando gerencia responda.' : (r.datos.error || 'No se pudo.'));
        return cargar();
    }
    if (b.dataset.anular) {
        if (!confirm('¿Anular lo que has pedido?')) return;
        b.disabled = true;
        const r = await api('POST', '/api/horarios?modulo=mis-vacaciones&accion=anular', { id: Number(b.dataset.anular) });
        toast(r.ok ? 'Anulado.' : (r.datos.error || 'No se pudo.'));
        return cargar();
    }
    if (b.id === 'verLibres' || b.id === 'verTodas') { soloLibres = b.id === 'verLibres'; return pintar(); }
    if (b.id === 'btnDejar') return dejar();
    if (b.id === 'anioAntes' || b.id === 'anioDespues') { anio += b.id === 'anioAntes' ? -1 : 1; return pintar(); }
    if (b.id === 'btnSueltos') {
        origen = null; pintar();
        const { sueltos, sueltos_total: total } = datos.anios.find((a) => a.anio === anio).saldo;
        return abrir({ titulo: 'Coger días sueltos', sub: `De los ${total} días sueltos de ${anio} te quedan ${Math.max(0, total - sueltos)}. ${SIN_LIBRAR}`, tipo: 'vacaciones', elegir: true });
    }
    if (b.id === 'btnComp') {
        origen = null; pintar();
        return abrir({ titulo: 'Recuperar festivos trabajados', sub: `${textoBolsa()} No se cogen en festivos ni en sus vísperas.`, tipo: 'compensacion', elegir: true });
    }
});
$('inDesde').addEventListener('change', () => { if (!$('inHasta').value || $('inHasta').value < $('inDesde').value) $('inHasta').value = $('inDesde').value; });
// Cambiar días sueltos va solo en la hoja: si se cierra, no queda nada a medias. Una semana sigue eligiéndose en el calendario.
const cancelar = () => { if (origen && origen.clase !== 'semana') origen = null; cerrar(); };
$('btnCancelar').addEventListener('click', cancelar);
$('velo').addEventListener('click', (e) => { if (e.target === $('velo')) cancelar(); });
$('btnVolver').addEventListener('click', () => { location.href = '/mi-semana.html'; });

if (!sesion?.sesion) sinSesion(); else cargar();
