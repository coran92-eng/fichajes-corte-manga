'use strict';
// «Hoy» de gerencia: lo que espera una decisión, con su botón. Datos de ?modulo=hoy (api/_hoy.js).

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ddmm = (f) => { const [, m, d] = String(f || '').split('-'); return d && m ? `${d}/${m}` : String(f || ''); };
const euros = (n) => `${Number(n) >= 0 ? '+' : '−'}${Math.abs(Number(n) || 0).toFixed(2).replace('.', ',')} €`;
const haceHoras = (ts) => { const h = Math.round((Date.now() - Number(ts)) / 3600000); return h < 1 ? 'hace menos de 1 h' : `hace ${h} h`; };
const TURNO = { manana: 'mañana', tarde: 'tarde' };

function toast(texto) {
    const t = document.getElementById('toast');
    t.textContent = texto;
    t.classList.add('visible');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove('visible'), 3200);
}

// Cuándo avisar de llegar tarde, no fichar y no cerrar el turno (solo gerencia).
async function prepararAjustesAvisos() {
    if (!sessionStorage.getItem('adminToken')) return;
    const caja = document.getElementById('ajustesAvisos');
    const { ok, datos } = await api('GET', '/api/horarios?modulo=ajustes-avisos');
    if (!ok) return;
    document.getElementById('aTarde').value = datos.tarde_min;
    document.getElementById('aEntrada').value = datos.sin_entrada_min;
    document.getElementById('aSalida').value = datos.sin_salida_min;
    document.getElementById('aRecordatorio').value = datos.recordatorio_min ?? 30;
    caja.classList.remove('hidden');
    document.getElementById('formAvisos').addEventListener('submit', async (e) => {
        e.preventDefault();
        const r = await api('PUT', '/api/horarios?modulo=ajustes-avisos', {
            tarde_min: Number(document.getElementById('aTarde').value),
            sin_entrada_min: Number(document.getElementById('aEntrada').value),
            sin_salida_min: Number(document.getElementById('aSalida').value),
            recordatorio_min: Number(document.getElementById('aRecordatorio').value),
        });
        toast(r.ok ? 'Guardado' : (r.datos.error || 'No se ha podido guardar'));
    });
}

async function api(metodo, url, cuerpo) {
    try {
        const r = await fetch(url, {
            method: metodo,
            headers: { 'Content-Type': 'application/json' },
            body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        });
        if (metodo === 'GET' && typeof siNoAutorizado === 'function' && siNoAutorizado(r, 'login.html')) return { ok: false, datos: {} };
        return { ok: r.ok, datos: await r.json().catch(() => ({})) };
    } catch {
        return { ok: false, datos: { error: 'Sin conexión' } };
    }
}

/** Semana ISO ('2027-W02') del lunes dado: así la guarda la tabla de horarios. */
function semanaIso(lunes) {
    const jueves = new Date(`${lunes}T00:00:00Z`);
    jueves.setUTCDate(jueves.getUTCDate() - ((jueves.getUTCDay() + 6) % 7) + 3);
    const año = jueves.getUTCFullYear();
    const sem1 = new Date(Date.UTC(año, 0, 4)); // el 4 de enero siempre cae en la semana 1
    const n = 1 + Math.round(((jueves - sem1) / 86400000 - 3 + ((sem1.getUTCDay() + 6) % 7)) / 7);
    return `${año}-W${String(n).padStart(2, '0')}`;
}

function tarjeta(titulo, items) {
    if (!items.length) return '';
    return `<section class="card"><h2>${esc(titulo)} <span class="n">${items.length}</span></h2>${items.join('')}</section>`;
}
const item = (que, detalle, acciones = '') => `<div class="item"><div class="que"><b>${que}</b><span>${detalle}</span></div><div class="acciones">${acciones}</div></div>`;

function textoHoras(resumen) {
    const partes = [];
    const sobran = Object.entries(resumen?.horas_sobrantes || {}).filter(([, h]) => h > 0);
    const faltan = Object.entries(resumen?.horas_que_faltan || {}).filter(([, h]) => h > 0);
    if (sobran.length) partes.push(`Sobran: ${sobran.map(([n, h]) => `${esc(n)} ${h} h`).join(', ')}`);
    if (faltan.length) partes.push(`Faltan: ${faltan.map(([n, h]) => `${esc(n)} ${h} h`).join(', ')}`);
    return partes.join(' · ') || 'Horas cuadradas con los contratos.';
}

function pintar(h) {
    document.getElementById('fecha').textContent = new Date().toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
    const bloques = [];

    bloques.push(tarjeta('Correcciones de fichaje', h.correcciones.map((c) => {
        const que = c.tipo_solicitud === 'crear' ? 'añadir' : c.tipo_solicitud === 'eliminar' ? 'quitar' : 'cambiar';
        const horas = c.hora_original && c.hora_propuesta ? `${esc(String(c.hora_original).slice(0, 5))} → ${esc(String(c.hora_propuesta).slice(0, 5))}`
            : esc(String(c.hora_propuesta || c.hora_original || '').slice(0, 5));
        return item(`${esc(c.empleado)} quiere ${que} su ${esc(String(c.tipo_fichaje).replace(/_/g, ' '))} del ${ddmm(c.fecha)}`,
            `${horas}${c.motivo ? ` · «${esc(c.motivo)}»` : ''}`,
            `<button class="verde" data-accion="aprobar" data-id="${c.id}">Aprobar</button><button class="rojo" data-accion="rechazar" data-id="${c.id}">Rechazar</button>`);
    })));

    const turnoTxt = (t) => t ? `${ddmm(t.fecha)} de ${esc(String(t.hora_entrada).slice(0, 5))} a ${esc(String(t.hora_salida).slice(0, 5))}` : '(ya no existe)';
    bloques.push(tarjeta('Cambios de turno', (h.cambios || []).map((c) => item(
        c.turno_companero
            ? `${esc(c.solicitante)} ↔ ${esc(c.companero)}: se cambian el ${turnoTxt(c.turno)} y el ${turnoTxt(c.turno_companero)}`
            : `${esc(c.companero)} hará el turno de ${esc(c.solicitante)} del ${turnoTxt(c.turno)}`,
        [c.mensaje ? `«${esc(c.mensaje)}»` : '', ...(c.avisos || []).map((a) => `<span class="rojo-t">⚠ ${esc(a)}</span>`)].filter(Boolean).join(' · ') || 'Los dos están de acuerdo.',
        `<button class="verde" data-accion="cambio-si" data-id="${c.id}">Aprobar</button><button class="rojo" data-accion="cambio-no" data-id="${c.id}">Rechazar</button>`))));

    bloques.push(tarjeta('Horarios por validar', h.semanas.map((s) => item(
        `Semana del ${ddmm(s.lunes)}${s.centro ? ` · ${esc(s.centro)}` : ''}`, textoHoras(s.resumen),
        `<a class="boton azul" href="/cuadrante.html?centro=${encodeURIComponent(s.centro || '')}&lunes=${esc(s.lunes)}">Ver cuadrante</a><a class="boton gris" href="/horario-encargado.html">Retocar</a><button class="verde" data-accion="validar" data-lunes="${esc(s.lunes)}" data-centro="${esc(s.centro)}">Validar y publicar</button>`,
    ))));

    // Solo gerencia valida las propinas: el encargado no ve aquí lo que él mismo ha enviado.
    if (sessionStorage.getItem('adminToken')) {
        const eu = (x) => `${Number(x || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
        bloques.push(tarjeta('Propinas por validar', (h.propinas || []).map((x) => item(
            `${esc(x.nombre)} · ${esc(x.centro)}`, `${eu(x.total)} enviado por ${x.por === 'gerencia' ? 'gerencia' : 'el encargado'}. Revísalo y valídalo.`,
            `<a class="boton azul" href="/propinas.html?centro=${encodeURIComponent(x.centro)}&periodo=${x.periodo}">Revisar</a>`))));
    }

    bloques.push(tarjeta('Horas de festivos declaradas', (h.declaraciones || []).map((x) => item(
        `${esc(x.empleado)} ha declarado ${x.lineas} ${x.lineas === 1 ? 'día' : 'días'}`, 'Festivos de antes de la app: compruébalos y apruébalos para que entren en su bolsa.',
        `<a class="boton azul" href="/persona.html?nombre=${encodeURIComponent(x.empleado)}">Revisar</a>`))));

    bloques.push(tarjeta('Horarios hechos a mano por validar', (h.horariosManuales || []).map((s) => item(
        `Semana del ${ddmm(s.lunes)} · ${esc(s.centro)}`, `${s.turnos} ${s.turnos === 1 ? 'turno' : 'turnos'} sin validar, hechos en Horario de turno.`,
        `<a class="boton gris" href="/horario-encargado.html">Revisar</a><button class="verde" data-accion="validar" data-lunes="${esc(s.lunes)}" data-centro="${esc(s.centro)}">Validar y publicar</button>`))));

    bloques.push(tarjeta('Turnos sin cerrar', h.sinCerrar.map((s) => item(
        `${esc(s.empleado)} no ha fichado la salida`, `Última marca ${haceHoras(s.desde)}${s.centro ? ` · ${esc(s.centro)}` : ''}`,
        '<a class="boton azul" href="/mantenimiento.html">Arreglar</a>',
    ))));

    bloques.push(tarjeta('Caja', h.cajas.map((c) => item(
        `<span class="${c.semaforo === 'rojo' ? 'rojo-t' : ''}">${c.semaforo === 'rojo' ? 'Descuadre' : 'Caja en naranja'}</span> · ${esc(c.centro)}`,
        `${esc(TURNO[c.turno] || c.turno)} del ${ddmm(c.fecha)} · ${esc(c.empleado)} · efectivo ${euros(c.dif_efectivo)}, tarjeta ${euros(c.dif_tarjeta)}`,
        `<a class="boton gris" href="/caja-admin.html">Ver</a><button class="gris" data-accion="visto" data-tipo="caja" data-ref="${c.id}">Visto</button>`,
    ))));

    bloques.push(tarjeta('Roturas y cosas agotadas', h.incidencias.map((n) => item(
        `${n.prioridad === 'alta' ? '<span class="rojo-t">Urgente</span> · ' : ''}${esc(n.texto)}`,
        `${n.tipo === 'falta' ? 'Se ha acabado' : 'Incidencia'} · ${esc(n.centro)} · ${esc(n.autor || 'sin autor')} · ${ddmm(n.fecha_operativa)}`,
        `<button class="verde" data-accion="resuelta" data-id="${n.id}">Resuelta</button>`,
    ))));

    bloques.push(tarjeta('Tareas bloqueantes sin hacer', h.tareas.map((t) => item(
        esc(t.nombre), `${esc(t.centro)} · ${ddmm(t.fecha_operativa)}`,
        `<button class="gris" data-accion="visto" data-tipo="tarea" data-ref="${t.id}">Visto</button>`,
    ))));

    if (h.paraRevisar.length) {
        const lista = h.paraRevisar.map((a) => item(esc(a.titulo), `${esc(a.texto)}${a.centro ? ` · ${esc(a.centro)}` : ''}`)).join('');
        bloques.push(`<section class="card"><h2>Para revisar <span class="n">${h.paraRevisar.length}</span></h2>${lista}
            <div class="acciones" style="margin-top:8px"><button class="gris" data-accion="revisado" data-ids="${h.paraRevisar.map((a) => a.id).join(',')}">Visto todo</button></div></section>`);
    }

    // Del 25 al 5: toca cerrar las horas del mes para el gestor (solo gerencia las ve).
    const dia = new Date().getDate();
    if (sessionStorage.getItem('adminToken') && (dia >= 25 || dia <= 5)) {
        const d = new Date();
        if (dia <= 5) d.setMonth(d.getMonth() - 1);
        const mesNombre = d.toLocaleDateString('es-ES', { month: 'long' });
        bloques.push(`<section class="card"><h2>Horas para nóminas</h2>${item(`Horas de ${esc(mesNombre)} para el gestor`,
            dia >= 25 ? 'Revisa quién se va del contrato y arregla los turnos sin cerrar antes de fin de mes.' : 'El mes ya está cerrado: descárgalas y mándalas.',
            '<a class="boton azul" href="/nominas.html">Ver horas</a>')}</section>`);
    }

    document.getElementById('pendientes').innerHTML = bloques.join('');
    document.getElementById('todoEnOrden').classList.toggle('hidden', h.pendientes > 0);

    const centros = Object.entries(h.dentro || {});
    document.getElementById('centros').innerHTML = centros.length
        ? centros.map(([c, nombres]) => `<div class="centro"><b>${esc(c || 'Sin centro')}</b>${nombres.map(esc).join(', ')}</div>`).join('')
        : '<p class="sub">Ahora mismo no hay nadie fichado dentro.</p>';

    const eq = h.equipo || {};
    const faltas = [];
    if (eq.sinPin?.length) faltas.push(`<p class="sub">Sin PIN (no pueden entrar en la app):</p><div class="chips">${eq.sinPin.map((n) => `<span class="chip">${esc(n)}</span>`).join('')}</div>`);
    if (eq.sinFicha?.length) faltas.push(`<p class="sub" style="margin-top:8px">Sin ficha de horario (no entran en el horario automático ni pueden pedir días):</p><div class="chips">${eq.sinFicha.map((n) => `<span class="chip">${esc(n)}</span>`).join('')}</div>`);
    if (faltas.length) faltas.push('<div class="acciones" style="margin-top:10px"><a class="boton gris" href="/admin.html?seccion=empleados">Equipo</a><a class="boton gris" href="/horarios-gestion.html">Plantilla del horario</a></div>');
    document.getElementById('equipo').innerHTML = faltas.join('');
    document.getElementById('equipoCard').classList.toggle('hidden', !faltas.length);
}

async function cargar() {
    const r = await api('GET', '/api/horarios?modulo=hoy');
    if (!r.ok) { toast(r.datos.error || 'No se ha podido cargar.'); return; }
    pintar(r.datos);
}

async function accion(b) {
    const a = b.dataset.accion;
    b.disabled = true;
    let r = { ok: true, datos: {} };
    if (a === 'aprobar' || a === 'rechazar') {
        const nota = a === 'rechazar' ? (prompt('¿Por qué? (lo verá la persona, opcional)') ?? null) : '';
        if (nota === null) { b.disabled = false; return; }
        r = await api('PUT', '/api/solicitudes', { id: b.dataset.id, estado: a === 'aprobar' ? 'aprobada' : 'rechazada', nota_admin: nota });
    } else if (a === 'validar') {
        if (!confirm(`¿Validar y publicar la semana del ${ddmm(b.dataset.lunes)}? A cada uno le llegará su horario.`)) { b.disabled = false; return; }
        r = await api('PUT', '/api/horarios', { semana: semanaIso(b.dataset.lunes), centro: b.dataset.centro, estado: 'validado' });
        if (r.ok && !r.datos.filas) r = { ok: false, datos: { error: 'No había turnos de esa semana para validar. Revísala en Horario de turno.' } };
    } else if (a === 'cambio-si' || a === 'cambio-no') {
        const nota = a === 'cambio-no' ? (prompt('¿Por qué? (lo verán los dos, opcional)') ?? null) : '';
        if (nota === null) { b.disabled = false; return; }
        r = await api('POST', '/api/horarios?modulo=cambios&accion=resolver', { id: Number(b.dataset.id), aprobar: a === 'cambio-si', nota });
    } else if (a === 'resuelta') {
        r = await api('PUT', '/api/turno-notas', { id: b.dataset.id, estado: 'resuelta', empleado: 'Gerencia' });
    } else if (a === 'visto') {
        r = await api('POST', '/api/horarios?modulo=hoy&accion=visto', { tipo: b.dataset.tipo, ref: b.dataset.ref });
    } else if (a === 'revisado') {
        for (const id of b.dataset.ids.split(',')) {
            r = await api('POST', '/api/horarios?modulo=hoy&accion=visto', { tipo: 'revisar', ref: id });
            if (!r.ok) break;
        }
    }
    if (!r.ok) { toast(r.datos.error || 'No se ha podido hacer.'); b.disabled = false; return; }
    toast('Hecho');
    cargar();
}

// ── Avisos en este móvil (push de gerencia) ────────────────────────────────
const claveBytes = (b64) => {
    const relleno = '='.repeat((4 - (b64.length % 4)) % 4);
    const crudo = atob((b64 + relleno).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from([...crudo].map((c) => c.charCodeAt(0)));
};

async function prepararAvisos() {
    const card = document.getElementById('avisosCard');
    const texto = document.getElementById('avisosTexto');
    const boton = document.getElementById('btnAvisos');
    const probar = document.getElementById('btnProbar');
    card.classList.remove('hidden');
    if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
        texto.textContent = /iPhone|iPad/.test(navigator.userAgent)
            ? 'En iPhone los avisos solo funcionan con la app instalada: Safari → Compartir → «Añadir a pantalla de inicio», y ábrela desde el icono.'
            : 'Este navegador no admite avisos. Mientras tanto, lo urgente te llega por Telegram.';
        boton.classList.add('hidden');
        return;
    }
    const reg = await navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready);
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === 'granted') {
        texto.textContent = 'Avisos activados en este móvil ✓ Lo urgente te llega aquí al momento.';
        boton.textContent = 'Desactivar';
        boton.className = 'gris';
        probar.classList.remove('hidden');
        boton.onclick = async () => {
            await api('DELETE', '/api/horarios?modulo=push-gerencia', { endpoint: sub.endpoint });
            await sub.unsubscribe().catch(() => {});
            toast('Avisos desactivados');
            prepararAvisos();
        };
        return;
    }
    probar.classList.add('hidden');
    boton.textContent = 'Activar avisos';
    boton.className = 'azul';
    boton.onclick = async () => {
        boton.disabled = true;
        try {
            if (await Notification.requestPermission() !== 'granted') {
                toast('Sin permiso: actívalo en los ajustes del móvil para esta app.');
                return;
            }
            const { datos } = await api('GET', '/api/horarios?modulo=push-gerencia');
            const nueva = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claveBytes(datos.clave) });
            const r = await api('POST', '/api/horarios?modulo=push-gerencia', { suscripcion: nueva.toJSON() });
            toast(r.ok ? 'Avisos activados' : (r.datos.error || 'No se han podido activar.'));
        } finally {
            boton.disabled = false;
            prepararAvisos();
        }
    };
}

document.getElementById('btnProbar').addEventListener('click', async (e) => {
    e.target.disabled = true;
    const r = await api('POST', '/api/horarios?modulo=push-gerencia&accion=prueba');
    toast(r.ok ? 'Enviado. Si no salta, mira las notificaciones del móvil.' : (r.datos.error || 'No se ha podido enviar.'));
    setTimeout(() => { e.target.disabled = false; }, 5000);
});
document.getElementById('pendientes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-accion]');
    if (b) accion(b);
});
document.getElementById('btnRecargar').addEventListener('click', cargar);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cargar(); });

// Gerencia también hace de reloj de avisos mientras tiene esto abierto (ver app.js).
const latir = () => { if (document.visibilityState === 'visible') fetch('/api/horarios?modulo=reloj', { method: 'POST' }).catch(() => {}); };

cargar();
prepararAvisos().catch(() => {});
prepararAjustesAvisos().catch(() => {});
latir();
setInterval(latir, 5 * 60 * 1000);
setInterval(cargar, 2 * 60 * 1000);
